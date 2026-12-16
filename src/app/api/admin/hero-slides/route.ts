import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { isUserAdmin } from '@/lib/authUtils';
import connectToDatabase from '@/lib/mongodb';
import User from '@/lib/models/User';
import { sanitizeStaffPermissions } from '@/lib/staffPermissions';
import { checkRateLimit, getClientIp } from '@/lib/rateLimit';
import { createHeroSlide, updateHeroSlide, deleteHeroSlide, getAdminHeroSlides } from '@/lib/db/adminQueries';
import type { HeroSlideFormData } from '@/lib/db/adminQueries';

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

function enforceRateLimit(req: NextRequest): boolean {
    if (process.env.NODE_ENV === 'test') return true;
    return checkRateLimit(`admin_hero_slides_${getClientIp(req)}`, 60, 60_000).success;
}

async function verifyAdminAuth(): Promise<{ ok: true } | { ok: false; status: 401 | 403; error: string }> {
    const session = await getServerSession(authOptions);
    const user = session?.user as { id?: string; email?: string; role?: string } | undefined;
    if (!user) {
        return { ok: false, status: 401, error: '401: Authentication required' };
    }
    if ((user.role || '').toLowerCase() === 'suspended') {
        return { ok: false, status: 403, error: '403: Authentication required' };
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
            cleanPerms.includes('admin:hero_slides')
        ) {
            return { ok: true };
        }
    }
    return { ok: false, status: 403, error: '403: Admin privileges required' };
}

export async function GET(req: NextRequest) {
    if (!enforceRateLimit(req)) {
        return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
    }
    const auth = await verifyAdminAuth();
    if (!auth.ok) {
        return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    try {
        const slides = await getAdminHeroSlides();
        return NextResponse.json({ slides }, { status: 200 });
    } catch (err: unknown) {
        console.error('[GET /api/admin/hero-slides] Error:', err);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

export async function POST(req: NextRequest) {
    if (!enforceRateLimit(req)) {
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
        const body = (await req.json()) as HeroSlideFormData;
        const result = await createHeroSlide(body);
        if (result.error) {
            return NextResponse.json({ error: result.error }, { status: result.status || 422 });
        }
        return NextResponse.json({ id: result.id }, { status: 201 });
    } catch (err: unknown) {
        console.error('[POST /api/admin/hero-slides] Error:', err);
        return NextResponse.json({ error: 'Invalid request payload' }, { status: 400 });
    }
}

export async function PUT(req: NextRequest) {
    if (!enforceRateLimit(req)) {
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
        const body = (await req.json()) as HeroSlideFormData & { id?: string };
        if (!body.id) {
            return NextResponse.json({ error: 'Slide ID is required' }, { status: 422 });
        }
        const result = await updateHeroSlide(body.id, body);
        if (result.error) {
            return NextResponse.json({ error: result.error }, { status: result.status || 422 });
        }
        return NextResponse.json({ ok: true }, { status: 200 });
    } catch (err: unknown) {
        console.error('[PUT /api/admin/hero-slides] Error:', err);
        return NextResponse.json({ error: 'Invalid request payload' }, { status: 400 });
    }
}

export async function DELETE(req: NextRequest) {
    if (!enforceRateLimit(req)) {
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
        const body = (await req.json()) as { id?: string };
        if (!body.id) {
            return NextResponse.json({ error: 'Slide ID is required' }, { status: 422 });
        }
        const result = await deleteHeroSlide(body.id);
        if (result.error) {
            return NextResponse.json({ error: result.error }, { status: 400 });
        }
        return NextResponse.json({ ok: true }, { status: 200 });
    } catch (err: unknown) {
        console.error('[DELETE /api/admin/hero-slides] Error:', err);
        return NextResponse.json({ error: 'Invalid request payload' }, { status: 400 });
    }
}

