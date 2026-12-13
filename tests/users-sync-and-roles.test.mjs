import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { extractClerkUserFields } from '../../src/lib/syncClerkUsers.ts';

const ADMIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(ADMIN_ROOT, '..');
const readAdminSrc = (rel) => fs.readFileSync(path.join(ADMIN_ROOT, 'src', rel), 'utf8');
const readStorefrontSrc = (rel) => fs.readFileSync(path.join(REPO_ROOT, 'src', rel), 'utf8');

describe('Clerk User Field Extraction & Directory Sync', () => {
    it('extracts normalized primary email, phone, name, and role safely from Clerk API payload', () => {
        const extracted = extractClerkUserFields({
            id: 'user_123',
            first_name: 'Nafis',
            last_name: 'Hasan',
            username: 'nafis',
            image_url: 'https://img.clerk.com/avatar.png',
            primary_email_address_id: 'email_1',
            email_addresses: [
                { id: 'email_2', email_address: 'Alt@Example.com', verification: { status: 'unverified' } },
                { id: 'email_1', email_address: 'Primary@Example.COM ', verification: { status: 'verified' } },
            ],
            primary_phone_number_id: 'phone_1',
            phone_numbers: [
                { id: 'phone_1', phone_number: '01712345678', verification: { status: 'verified' } },
            ],
            public_metadata: { role: 'superadmin' },
            created_at: 1730000000000,
            last_sign_in_at: 1730500000000,
        });

        assert.equal(extracted.clerkId, 'user_123');
        assert.equal(extracted.email, 'primary@example.com');
        assert.equal(extracted.phone, '+8801712345678');
        assert.equal(extracted.fullName, 'Nafis Hasan');
        assert.equal(extracted.displayName, 'Nafis');
        assert.equal(extracted.role, 'admin');
        assert.equal(extracted.isEmailVerified, true);
        assert.equal(extracted.isPhoneVerified, true);
        assert.equal(extracted.createdAt.getTime(), 1730000000000);
        assert.equal(extracted.lastLoginAt?.getTime(), 1730500000000);
    });

    it('defaults missing publicMetadata role to customer and handles absent last_sign_in_at', () => {
        const extracted = extractClerkUserFields({
            id: 'user_456',
            email_addresses: [{ id: 'e1', email_address: 'Shopper@Example.com' }],
            primary_email_address_id: 'e1',
            created_at: null,
            last_sign_in_at: null,
        });

        assert.equal(extracted.email, 'shopper@example.com');
        assert.equal(extracted.role, 'customer');
        assert.equal(extracted.displayName, 'shopper');
        assert.equal(extracted.lastLoginAt, null);
    });
});

describe('Admin Users & Guests Visibility Contracts', () => {
    it('supports role filtering without silently dropping admins by default', () => {
        const adminQueries = readAdminSrc('lib/db/adminQueries.ts');
        const usersRoute = readAdminSrc('app/api/admin/users/route.ts');

        assert.match(adminQueries, /role\?:\s*'all'\s*\|\s*'customer'\s*\|\s*'admin'/);
        assert.match(adminQueries, /filters\.role\s*===\s*'customer'/);
        assert.match(adminQueries, /filters\.role\s*===\s*'admin'/);
        assert.match(adminQueries, /syncClerkUsersToMongo/);
        assert.match(adminQueries, /syncMissingGuestsFromOrders/);
        assert.match(usersRoute, /searchParams\.get\('role'\)/);
        assert.match(usersRoute, /searchParams\.get\('sync'\)/);
    });

    it('protects internal storefront Clerk sync endpoint with constant-time REVALIDATE_SECRET', () => {
        const internalSyncRoute = readStorefrontSrc('app/api/internal/sync-clerk-users/route.ts');
        const customerSync = readAdminSrc('lib/customerSync.ts');

        assert.match(internalSyncRoute, /timingSafeEqual/);
        assert.match(internalSyncRoute, /REVALIDATE_SECRET/);
        assert.match(internalSyncRoute, /x-revalidate-secret/);
        assert.match(customerSync, /\/api\/internal\/sync-clerk-users/);
        assert.match(customerSync, /syncMissingGuestsFromOrders/);
    });

    it('loads guest counts on mount and exposes role filter & directory sync controls in Users UI', () => {
        const usersPage = readAdminSrc('app/admin/users/page.tsx');
        assert.match(usersPage, /useEffect\(\(\) => \{\s*void loadGuests\(\);\s*\}, \[loadGuests\]\)/);
        assert.match(usersPage, /roleFilter/);
        assert.match(usersPage, /handleForceSync/);
        assert.match(usersPage, /Sync Directory/);
    });
});
