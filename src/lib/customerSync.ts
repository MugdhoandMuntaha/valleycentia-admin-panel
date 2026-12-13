import connectToDatabase from '@/lib/mongodb';
import User from '@/lib/models/User';
import Guest from '@/lib/models/Guest';
import Order from '@/lib/models/Order';
import { normalizePhoneNumber } from '@/lib/phone';

const SYNC_TTL_MS = 60_000;
let lastClerkSyncAt = 0;
let lastGuestBackfillAt = 0;

interface ClerkEmailAddress {
    id: string;
    email_address: string;
    verification?: { status?: string };
}

interface ClerkPhoneNumber {
    id: string;
    phone_number: string;
    verification?: { status?: string };
}

interface ClerkApiUser {
    id: string;
    first_name?: string | null;
    last_name?: string | null;
    username?: string | null;
    image_url?: string | null;
    primary_email_address_id?: string | null;
    primary_phone_number_id?: string | null;
    email_addresses?: ClerkEmailAddress[];
    phone_numbers?: ClerkPhoneNumber[];
    public_metadata?: Record<string, unknown> | null;
    created_at?: number | null;
    last_sign_in_at?: number | null;
}

export interface SyncStatus {
    synced: boolean;
    source: 'direct' | 'storefront' | 'cached' | 'skipped';
    upserted?: number;
    error?: string;
}

/**
 * Ensures any Clerk users missing from MongoDB are synced before admin user queries run.
 * Uses direct CLERK_SECRET_KEY if present on admin-panel, otherwise delegates securely
 * to the storefront internal sync endpoint authenticated via REVALIDATE_SECRET.
 */
export async function syncClerkUsersToMongo(force = false): Promise<SyncStatus> {
    if (process.env.NODE_ENV === 'test') {
        return { synced: false, source: 'skipped' };
    }
    const now = Date.now();
    if (!force && now - lastClerkSyncAt < SYNC_TTL_MS) {
        return { synced: true, source: 'cached' };
    }

    const clerkSecret = process.env.CLERK_SECRET_KEY?.trim();
    if (clerkSecret) {
        try {
            const clerkUsers: ClerkApiUser[] = [];
            const pageSize = 100;
            for (let offset = 0; offset < 1000; offset += pageSize) {
                const res = await fetch(`https://api.clerk.com/v1/users?limit=${pageSize}&offset=${offset}`, {
                    headers: { Authorization: `Bearer ${clerkSecret}` },
                    cache: 'no-store',
                });
                if (!res.ok) {
                    throw new Error(`Clerk API responded ${res.status}`);
                }
                const batch = (await res.json()) as ClerkApiUser[];
                if (!Array.isArray(batch) || batch.length === 0) break;
                clerkUsers.push(...batch);
                if (batch.length < pageSize) break;
            }

            await connectToDatabase();
            let upserted = 0;
            for (const raw of clerkUsers) {
                if (!raw?.id) continue;
                const primaryEmail =
                    raw.email_addresses?.find(e => e.id === raw.primary_email_address_id) ||
                    raw.email_addresses?.[0];
                const email = primaryEmail?.email_address?.trim().toLowerCase() || undefined;
                const primaryPhone =
                    raw.phone_numbers?.find(p => p.id === raw.primary_phone_number_id) ||
                    raw.phone_numbers?.[0];
                const rawPhone = primaryPhone?.phone_number?.trim() || undefined;
                const phone = rawPhone ? normalizePhoneNumber(rawPhone) || rawPhone : undefined;
                const fullName = [raw.first_name, raw.last_name].filter(Boolean).join(' ').trim() || undefined;
                const displayName =
                    raw.first_name?.trim() ||
                    raw.username?.trim() ||
                    (email ? email.split('@')[0] : undefined);
                const metaRole = typeof raw.public_metadata?.role === 'string'
                    ? raw.public_metadata.role.trim().toLowerCase()
                    : '';
                const role: 'admin' | 'customer' =
                    metaRole === 'admin' || metaRole === 'superadmin' ? 'admin' : 'customer';

                const createdAt = typeof raw.created_at === 'number' && raw.created_at > 0
                    ? new Date(raw.created_at)
                    : new Date();
                const lastLoginAt = typeof raw.last_sign_in_at === 'number' && raw.last_sign_in_at > 0
                    ? new Date(raw.last_sign_in_at)
                    : null;

                const matchQuery: Record<string, unknown> = email
                    ? {
                          $or: [
                              { clerkId: raw.id },
                              {
                                  email,
                                  $or: [
                                      { clerkId: null },
                                      { clerkId: { $exists: false } },
                                      { clerkId: raw.id },
                                  ],
                              },
                          ],
                      }
                    : { clerkId: raw.id };

                const existing = await User.findOne(matchQuery)
                    .select('fullName displayName avatarUrl phone lastLoginAt role')
                    .lean();

                const setFields: Record<string, unknown> = {
                    clerkId: raw.id,
                    provider: 'clerk',
                };
                if (email) setFields.email = email;
                if (role === 'admin' && existing?.role !== 'admin') setFields.role = 'admin';
                if (fullName && !existing?.fullName) setFields.fullName = fullName;
                if (displayName && !existing?.displayName) setFields.displayName = displayName;
                if (raw.image_url && !existing?.avatarUrl) setFields.avatarUrl = raw.image_url;
                if (phone && !existing?.phone) setFields.phone = phone;
                if (
                    lastLoginAt &&
                    (!existing?.lastLoginAt || new Date(existing.lastLoginAt).getTime() < lastLoginAt.getTime())
                ) {
                    setFields.lastLoginAt = lastLoginAt;
                }

                await User.findOneAndUpdate(
                    matchQuery,
                    {
                        $set: setFields,
                        $setOnInsert: {
                            role,
                            status: 'active',
                            isEmailVerified: primaryEmail?.verification?.status === 'verified',
                            isPhoneVerified: primaryPhone?.verification?.status === 'verified',
                            statusHistory: [{
                                status: 'active',
                                note: 'Synced from Clerk directory',
                                changedBy: 'system',
                                createdAt,
                            }],
                            isAnonymized: false,
                            permissions: [],
                            createdAt,
                        },
                    },
                    { upsert: true, new: true }
                );
                upserted += 1;
            }
            lastClerkSyncAt = Date.now();
            return { synced: true, source: 'direct', upserted };
        } catch (err) {
            console.warn('[Admin CustomerSync] Direct Clerk sync failed:', err);
        }
    }

    const storefrontUrl = (
        process.env.STOREFRONT_URL ||
        process.env.NEXT_PUBLIC_BASE_URL ||
        'http://localhost:3000'
    ).replace(/\/$/, '');
    const secret = process.env.REVALIDATE_SECRET?.trim();
    if (!secret) {
        return { synced: false, source: 'skipped', error: 'Neither CLERK_SECRET_KEY nor REVALIDATE_SECRET is set' };
    }

    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        const res = await fetch(`${storefrontUrl}/api/internal/sync-clerk-users`, {
            method: 'POST',
            headers: { 'x-revalidate-secret': secret },
            cache: 'no-store',
            signal: controller.signal,
        });
        clearTimeout(timer);
        if (!res.ok) {
            return { synced: false, source: 'storefront', error: `Storefront sync returned ${res.status}` };
        }
        const data = (await res.json()) as { upserted?: number };
        lastClerkSyncAt = Date.now();
        return { synced: true, source: 'storefront', upserted: data.upserted || 0 };
    } catch (err) {
        console.warn('[Admin CustomerSync] Storefront bridge sync failed:', err);
        return { synced: false, source: 'storefront', error: err instanceof Error ? err.message : String(err) };
    }
}

/**
 * Backfills legacy guest orders (`userId: null`) into `guests` when a phone number has
 * no existing `Guest` document yet, so historical guest checkouts appear in Admin -> Guests.
 */
export async function syncMissingGuestsFromOrders(force = false): Promise<{ created: number }> {
    if (process.env.NODE_ENV === 'test') {
        return { created: 0 };
    }
    const now = Date.now();
    if (!force && now - lastGuestBackfillAt < SYNC_TTL_MS) {
        return { created: 0 };
    }

    try {
        await connectToDatabase();
        const existingGuests = await Guest.find({}).select('phone').lean();
        const existingPhones = new Set(existingGuests.map(g => g.phone));

        const guestOrders = await Order.find({
            $or: [{ userId: null }, { userId: { $exists: false } }],
            isDeleted: { $ne: true },
            shippingPhone: { $exists: true, $nin: [null, ''] },
        })
            .select('_id shippingName shippingPhone shippingAddressLine1 shippingAddressLine2 shippingCity shippingState shippingPostalCode shippingCountry total createdAt')
            .sort({ createdAt: 1 })
            .lean();

        const grouped = new Map<string, {
            phone: string;
            name: string | null;
            firstSeen: Date;
            lastSeen: Date;
            orderCount: number;
            totalSpend: number;
            orderIds: unknown[];
            addresses: Array<{
                fullName: string;
                phone: string;
                addressLine1: string;
                addressLine2: string | null;
                city: string;
                state: string | null;
                postalCode: string | null;
                country: string;
                createdAt: Date;
            }>;
        }>();

        for (const o of guestOrders) {
            const rawPhone = typeof o.shippingPhone === 'string' ? o.shippingPhone.trim() : '';
            if (!rawPhone) continue;
            const normPhone = normalizePhoneNumber(rawPhone) || rawPhone;
            if (existingPhones.has(normPhone)) continue;

            const orderDate = o.createdAt instanceof Date ? o.createdAt : new Date();
            const existingGroup = grouped.get(normPhone);
            const addressEntry = {
                fullName: (o.shippingName && String(o.shippingName).trim()) || 'Guest Customer',
                phone: normPhone,
                addressLine1: (o.shippingAddressLine1 && String(o.shippingAddressLine1).trim()) || 'N/A',
                addressLine2: o.shippingAddressLine2 ? String(o.shippingAddressLine2).trim() : null,
                city: (o.shippingCity && String(o.shippingCity).trim()) || 'Dhaka',
                state: o.shippingState ? String(o.shippingState).trim() : null,
                postalCode: o.shippingPostalCode ? String(o.shippingPostalCode).trim() : null,
                country: (o.shippingCountry && String(o.shippingCountry).trim()) || 'Bangladesh',
                createdAt: orderDate,
            };

            if (!existingGroup) {
                grouped.set(normPhone, {
                    phone: normPhone,
                    name: o.shippingName ? String(o.shippingName).trim() : null,
                    firstSeen: orderDate,
                    lastSeen: orderDate,
                    orderCount: 1,
                    totalSpend: Number(o.total) || 0,
                    orderIds: [o._id],
                    addresses: [addressEntry],
                });
            } else {
                existingGroup.orderCount += 1;
                existingGroup.totalSpend += Number(o.total) || 0;
                if (o.shippingName && String(o.shippingName).trim()) {
                    existingGroup.name = String(o.shippingName).trim();
                }
                if (orderDate < existingGroup.firstSeen) existingGroup.firstSeen = orderDate;
                if (orderDate > existingGroup.lastSeen) existingGroup.lastSeen = orderDate;
                existingGroup.orderIds.push(o._id);
                if (!existingGroup.addresses.some(a => a.addressLine1 === addressEntry.addressLine1 && a.city === addressEntry.city)) {
                    existingGroup.addresses.push(addressEntry);
                }
            }
        }

        let created = 0;
        const retentionExpiresAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
        for (const group of grouped.values()) {
            try {
                await Guest.create({
                    phone: group.phone,
                    name: group.name,
                    email: null,
                    status: 'active',
                    firstSeen: group.firstSeen,
                    lastSeen: group.lastSeen,
                    orderCount: group.orderCount,
                    totalSpend: group.totalSpend,
                    orderIds: group.orderIds,
                    orderMetadata: [],
                    addresses: group.addresses,
                    changeHistory: [],
                    isMerged: false,
                    retentionExpiresAt,
                });
                existingPhones.add(group.phone);
                created += 1;
            } catch {
                // Concurrent insert duplicate key guard
            }
        }

        lastGuestBackfillAt = Date.now();
        return { created };
    } catch (err) {
        console.warn('[Admin CustomerSync] Guest backfill failed:', err);
        return { created: 0 };
    }
}
