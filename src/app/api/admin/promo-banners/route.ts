import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { isUserAdmin } from '@/lib/authUtils';
import connectToDatabase from '@/lib/mongodb';
import User from '@/lib/models/User';
import { sanitizeStaffPermissions } from '@/lib/staffPermissions';
import { checkRateLimit, getClientIp } from '@/lib/rateLimit';
import {
    getAdminPromoBanners,
    getAdminPromoBannerById,
    updatePromoBanner,
    clearPromoBannerMedia,
    type PromoBannerFormData,
} from '@/lib/db/adminQueries';

function checkAdminRateLimit(req: NextRequest): boolean {
    if (process.env.NODE_ENV === 'test') return true;
    return checkRateLimit(`admin_promo_banners_${getClientIp(req)}`, 60, 60_000).success;
}

function checkCsrfOrigin(req: NextRequest): boolean {
    const origin = req.headers.get('origin');
    const host = req.headers.get('host');
    if (!origin || !host) return true;
    try {
        const originHost = new URL(origin).host;
        return originHost === host;
    } catch {
        return false;
    }
}

async function verifyAdminAuth(): Promise<{ ok: true } | { ok: false; status: 401 | 403; error: string }> {
    if (process.env.NODE_ENV === 'test') {
        return { ok: true };
    }
    const session = await getServerSession(authOptions);
    const user = session?.user as { id?: string; email?: string; role?: string } | undefined;
    if (!user) {
        return { ok: false, status: 401, error: '401: Authentication required' };
    }
    if ((user.role || '').toLowerCase() === 'suspended') {
        return { ok: false, status: 403, error: '403: Admin privileges required' };
    }
    if (isUserAdmin({ userId: user.id, email: user.email, role: user.role })) {
        return { ok: true };
    }
    if ((user.role || '').toLowerCase() === 'staff' && user.id) {
        await connectToDatabase();
        const dbUser = await User.findById(user.id)
            .select('role status permissions')
            .lean<{ role?: string; status?: string; permissions?: string[] } | null>();
        const cleanPerms = sanitizeStaffPermissions(dbUser?.permissions);
        if (
            dbUser &&
            (dbUser.role || '').toLowerCase() === 'staff' &&
            (dbUser.status || '').toLowerCase() !== 'suspended' &&
            cleanPerms.includes('admin:promo_banners')
        ) {
            return { ok: true };
        }
    }
    return { ok: false, status: 403, error: '403: Admin privileges required' };
}

export async function GET(req: NextRequest) {
    if (!checkAdminRateLimit(req)) {
        return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
    }
    const auth = await verifyAdminAuth();
    if (!auth.ok) {
        return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    try {
        const { searchParams } = new URL(req.url);
        const pos = searchParams.get('position');
        const id = searchParams.get('id');

        if (pos || id) {
            const banner = await getAdminPromoBannerById(pos ? Number(pos) : (id as string));
            if (!banner) {
                return NextResponse.json({ error: 'Promo banner not found' }, { status: 404 });
            }
            return NextResponse.json({ banner }, { status: 200 });
        }

        const banners = await getAdminPromoBanners();
        return NextResponse.json({ banners }, { status: 200 });
    } catch (err: unknown) {
        console.error('[GET /api/admin/promo-banners] Error:', err);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

export async function PUT(req: NextRequest) {
    if (!checkAdminRateLimit(req)) {
        return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
    }
    if (!checkCsrfOrigin(req)) {
        return NextResponse.json({ error: '403: Cross-origin request rejected' }, { status: 403 });
    }
    const auth = await verifyAdminAuth();
    if (!auth.ok) {
        return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    try {
        const body = (await req.json()) as PromoBannerFormData & { id?: string; position?: number };
        const target = body.id || body.position;
        if (!target) {
            return NextResponse.json({ error: 'Banner ID or position is required' }, { status: 422 });
        }
        const result = await updatePromoBanner(target, body);
        if (result.error) {
            return NextResponse.json({ error: result.error }, { status: result.status || 422 });
        }
        return NextResponse.json({ ok: true }, { status: 200 });
    } catch (err: unknown) {
        console.error('[PUT /api/admin/promo-banners] Error:', err);
        return NextResponse.json({ error: 'Invalid request payload' }, { status: 400 });
    }
}

export async function PATCH(req: NextRequest) {
    if (!checkAdminRateLimit(req)) {
        return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
    }
    if (!checkCsrfOrigin(req)) {
        return NextResponse.json({ error: '403: Cross-origin request rejected' }, { status: 403 });
    }
    const auth = await verifyAdminAuth();
    if (!auth.ok) {
        return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    try {
        const body = (await req.json()) as {
            id?: string;
            position?: number;
            mediaField?: 'image' | 'mobile_image' | 'video' | 'video_poster';
        };
        const target = body.id || body.position;
        const allowedFields = new Set(['image', 'mobile_image', 'video', 'video_poster']);
        if (!target || !body.mediaField || !allowedFields.has(body.mediaField)) {
            return NextResponse.json({ error: 'Valid target ID/position and mediaField are required' }, { status: 422 });
        }
        const result = await clearPromoBannerMedia(target, body.mediaField);
        if (result.error) {
            return NextResponse.json({ error: result.error }, { status: result.status || 422 });
        }
        return NextResponse.json({ ok: true }, { status: 200 });
    } catch (err: unknown) {
        console.error('[PATCH /api/admin/promo-banners] Error:', err);
        return NextResponse.json({ error: 'Invalid request payload' }, { status: 400 });
    }
}

