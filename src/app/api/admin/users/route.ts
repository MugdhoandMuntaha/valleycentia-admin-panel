import { NextRequest, NextResponse } from 'next/server';
import { getAdminUsers, suspendUser, reactivateUser } from '@/lib/db/adminQueries';
import { checkRateLimit, getClientIp } from '@/lib/rateLimit';
import { sanitizeNoSql } from '@/lib/sanitize';

export async function GET(req: NextRequest) {
    try {
        const clientIp = getClientIp(req);
        const rateCheck = checkRateLimit(`admin_users_${clientIp}`, 60, 60000);
        if (!rateCheck.success) {
            return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
        }

        const { searchParams } = new URL(req.url);
        const page = searchParams.get('page') ? Number(searchParams.get('page')) : 1;
        const limit = searchParams.get('limit') ? Number(searchParams.get('limit')) : 10;
        const search = searchParams.get('search') || undefined;
        const rawRole = searchParams.get('role');
        const role = rawRole === 'customer' || rawRole === 'admin' || rawRole === 'all' ? rawRole : undefined;
        const status = (searchParams.get('status') as 'all' | 'active' | 'suspended') || undefined;
        const dateFrom = searchParams.get('dateFrom') || undefined;
        const dateTo = searchParams.get('dateTo') || undefined;
        const hasOrders = (searchParams.get('hasOrders') as 'all' | 'yes' | 'no') || undefined;
        const sortBy = (searchParams.get('sortBy') as 'name' | 'registered' | 'last_login' | 'spend' | 'orders') || undefined;
        const sortOrder = (searchParams.get('sortOrder') as 'asc' | 'desc') || undefined;
        const sync = searchParams.get('sync') === '1' || searchParams.get('sync') === 'true';

        const result = await getAdminUsers({
            page,
            limit,
            search,
            role,
            status,
            dateFrom,
            dateTo,
            hasOrders,
            sortBy,
            sortOrder,
            sync,
        });

        return NextResponse.json({ success: true, ...result });
    } catch (err: unknown) {
        const error = err as Error;
        const msg = error.message || 'Failed';
        if (msg.includes('401') || msg.includes('Authentication required')) {
            return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
        }
        if (msg.includes('403') || msg.includes('Forbidden') || msg.includes('privileges required')) {
            return NextResponse.json({ error: 'Forbidden: Administrative privileges required' }, { status: 403 });
        }
        console.error('[GET /api/admin/users] Error:', err);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

function checkCsrfOrigin(req: NextRequest): boolean {
    const origin = req.headers.get('origin');
    const host = req.headers.get('host');
    if (!origin || !host) return true;
    try {
        return new URL(origin).host === host;
    } catch {
        return false;
    }
}

export async function POST(req: NextRequest) {
    try {
        if (!checkCsrfOrigin(req)) {
            return NextResponse.json({ error: 'Cross-origin request rejected' }, { status: 403 });
        }
        const clientIp = getClientIp(req);
        const rateCheck = checkRateLimit(`admin_users_mut_${clientIp}`, 30, 60000);
        if (!rateCheck.success) {
            return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
        }
        let rawBody: unknown;
        try {
            rawBody = await req.json();
        } catch {
            return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
        }
        const body = sanitizeNoSql(rawBody) as Record<string, unknown> | null;
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return NextResponse.json({ error: 'Invalid request payload' }, { status: 400 });
        }
        const { action, userId, reason, note } = body;

        if (typeof userId !== 'string' || !userId.trim()) {
            return NextResponse.json({ error: 'Valid userId is required' }, { status: 400 });
        }
        const cleanUserId = userId.trim();
        const cleanReason = typeof reason === 'string' && reason.trim() ? reason.trim() : 'Suspended by admin';
        const cleanNote = typeof note === 'string' && note.trim() ? note.trim() : 'Reactivated by admin';

        if (action === 'suspend') {
            const res = await suspendUser(cleanUserId, cleanReason);
            if (res.error) return NextResponse.json({ error: res.error }, { status: 400 });
            return NextResponse.json({ success: true });
        } else if (action === 'reactivate') {
            const res = await reactivateUser(cleanUserId, cleanNote);
            if (res.error) return NextResponse.json({ error: res.error }, { status: 400 });
            return NextResponse.json({ success: true });
        }

        return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
    } catch (err: unknown) {
        const error = err as Error;
        const msg = error.message || 'Failed';
        if (msg.includes('401') || msg.includes('Authentication required')) {
            return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
        }
        if (msg.includes('403') || msg.includes('Forbidden')) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }
        console.error('[POST /api/admin/users] Error:', err);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

