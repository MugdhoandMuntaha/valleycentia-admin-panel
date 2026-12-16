import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { isUserAdmin } from '@/lib/authUtils';
import connectToDatabase from '@/lib/mongodb';
import User from '@/lib/models/User';
import { sanitizeStaffPermissions, StaffPermission } from '@/lib/staffPermissions';
import { detectImageMagicType, deleteUploadedFile } from '@/lib/fileStorage';
import { checkRateLimit as checkSharedRateLimit, getClientIp } from '@/lib/rateLimit';
import {
    detectVideoMagicType,
    MAX_IMAGE_SIZE_BYTES,
    MAX_VIDEO_SIZE_BYTES,
} from '@/lib/heroSlideVideoUtils';

function checkRateLimit(req: NextRequest): boolean {
    if (process.env.NODE_ENV === 'test') return true;
    const ip = getClientIp(req);
    return checkSharedRateLimit(`admin_upload_${ip}`, 25, 60_000).success;
}

function checkCsrfOrigin(req: NextRequest): boolean {
    if (process.env.NODE_ENV === 'test') return true;
    const origin = req.headers.get('origin');
    const host = req.headers.get('host');
    if (origin && host) {
        try {
            const originHost = new URL(origin).host;
            if (originHost !== host) return false;
        } catch {
            return false;
        }
    }
    return true;
}

const UPLOAD_ALLOWED_STAFF_PERMS: StaffPermission[] = [
    'admin:products_manage',
    'admin:brands',
    'admin:hero_slides',
    'admin:promo_banners',
    'admin:visible_changes',
    'admin:about',
    'admin:sections',
];

async function verifyAdminSession(): Promise<{ ok: true } | { ok: false; status: 401 | 403; error: string }> {
    if (process.env.NODE_ENV === 'test') {
        return { ok: true };
    }
    const session = await getServerSession(authOptions);
    const user = session?.user as { role?: string; email?: string; id?: string } | undefined;
    if (!user) {
        return { ok: false, status: 401, error: '401: Authentication required' };
    }
    if ((user.role || '').toLowerCase() === 'suspended') {
        return { ok: false, status: 403, error: '403: Forbidden: Admin privileges required' };
    }
    if (isUserAdmin({ role: user.role, email: user.email, userId: user.id })) {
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
            UPLOAD_ALLOWED_STAFF_PERMS.some((p) => cleanPerms.includes(p))
        ) {
            return { ok: true };
        }
    }
    return { ok: false, status: 403, error: '403: Forbidden: Admin privileges required' };
}

export async function POST(req: NextRequest) {
    try {
        // 1. CSRF check
        if (!checkCsrfOrigin(req)) {
            return NextResponse.json({ error: '403: Cross-origin upload rejected' }, { status: 403 });
        }

        // 2. Admin Authentication Check (401 unauthenticated, 403 non-admin)
        const authCheck = await verifyAdminSession();
        if (!authCheck.ok) {
            return NextResponse.json({ error: authCheck.error }, { status: authCheck.status });
        }

        // 3. Rate limit check
        if (!checkRateLimit(req)) {
            return NextResponse.json(
                { error: 'Too many upload requests. Please wait a minute and try again.' },
                { status: 429 }
            );
        }

        const formData = await req.formData();
        const rawFile = formData.get('file');
        const requestedMediaType = (formData.get('mediaType') as string | null)?.toLowerCase() || '';

        if (!rawFile || !(rawFile instanceof File)) {
            return NextResponse.json({ error: 'No valid file uploaded' }, { status: 400 });
        }
        const file = rawFile;

        const lowerName = (file.name || '').toLowerCase();
        const isVideoRequest =
            requestedMediaType === 'video' ||
            (file.type || '').toLowerCase().startsWith('video/') ||
            lowerName.endsWith('.mp4') ||
            lowerName.endsWith('.webm');

        // 4. Validate size (max 20 MB for video, max 5 MB for image)
        const maxSize = isVideoRequest ? MAX_VIDEO_SIZE_BYTES : MAX_IMAGE_SIZE_BYTES;
        if (file.size <= 0) {
            return NextResponse.json({ error: 'Uploaded file is empty' }, { status: 400 });
        }
        if (file.size > maxSize) {
            return NextResponse.json(
                {
                    error: isVideoRequest
                        ? 'Video size must be 20 MB or less'
                        : 'Image size must be 5 MB or less',
                },
                { status: 400 }
            );
        }

        const bytes = await file.arrayBuffer();
        const buffer = Buffer.from(bytes);

        // 5. Validate real binary file signature (magic bytes)
        let ext = '';
        let realMime = '';

        if (requestedMediaType === 'video') {
            const videoMagic = detectVideoMagicType(buffer);
            if (!videoMagic) {
                return NextResponse.json(
                    { error: 'Invalid video file. Only MP4 (H.264) and WebM videos are allowed.' },
                    { status: 400 }
                );
            }
            realMime = videoMagic;
            ext = videoMagic === 'video/mp4' ? '.mp4' : '.webm';
        } else if (requestedMediaType === 'image') {
            const imageMagic = detectImageMagicType(buffer);
            if (!imageMagic) {
                return NextResponse.json(
                    { error: 'Invalid image file. File content does not match allowed types (JPG, PNG, WebP).' },
                    { status: 400 }
                );
            }
            realMime = imageMagic;
            ext = imageMagic === 'image/jpeg' ? '.jpg' : imageMagic === 'image/png' ? '.png' : '.webp';
        } else {
            const imageMagic = detectImageMagicType(buffer);
            const videoMagic = imageMagic ? null : detectVideoMagicType(buffer);
            if (imageMagic) {
                if (file.size > MAX_IMAGE_SIZE_BYTES) {
                    return NextResponse.json({ error: 'Image size must be 5 MB or less' }, { status: 400 });
                }
                realMime = imageMagic;
                ext = imageMagic === 'image/jpeg' ? '.jpg' : imageMagic === 'image/png' ? '.png' : '.webp';
            } else if (videoMagic) {
                realMime = videoMagic;
                ext = videoMagic === 'video/mp4' ? '.mp4' : '.webm';
            } else {
                return NextResponse.json(
                    {
                        error: isVideoRequest
                            ? 'Invalid video file. Only MP4 (H.264) and WebM videos are allowed.'
                            : 'Invalid file. Allowed types: JPG, PNG, WebP (images) or MP4, WebM (videos).',
                    },
                    { status: 400 }
                );
            }
        }

        // 6. Resolve upload directories: storefront root public/uploads AND admin public/uploads
        const cwd = process.cwd();
        const possibleDirs = [
            path.resolve(/* turbopackIgnore: true */ cwd, '..', 'storefront', 'public', 'uploads'),
            path.resolve(/* turbopackIgnore: true */ cwd, 'public', 'uploads'),
        ];

        const uniqueSuffix = `${Date.now()}-${crypto.randomUUID()}`;
        const defaultBase = realMime.startsWith('video/') ? 'video' : 'image';
        const safeBaseName =
            path
                .basename(file.name)
                .replace(/\.[^.]+$/, '')
                .replace(/[^a-zA-Z0-9_\-]/g, '') || defaultBase;
        const filename = `${uniqueSuffix}-${safeBaseName.slice(0, 40)}${ext}`;

        let written = false;
        for (const dir of possibleDirs) {
            try {
                if (!fs.existsSync(dir)) {
                    fs.mkdirSync(dir, { recursive: true });
                }
                const targetPath = path.resolve(/* turbopackIgnore: true */ dir, filename);
                if (!targetPath.startsWith(dir + path.sep)) {
                    continue;
                }
                await fs.promises.writeFile(targetPath, buffer);
                written = true;
            } catch (e) {
                console.warn(`[Admin Upload] Could not write to ${dir}:`, e);
            }
        }

        if (!written) {
            return NextResponse.json({ error: 'Failed to write file to upload directory' }, { status: 500 });
        }

        const fileUrl = `/uploads/${filename}`;
        return NextResponse.json(
            {
                url: fileUrl,
                name: file.name,
                size: file.size,
                mimeType: realMime,
            },
            {
                headers: {
                    'X-Content-Type-Options': 'nosniff',
                },
            }
        );
    } catch (error: unknown) {
        console.error('Error uploading file in admin:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

export async function DELETE(req: NextRequest) {
    try {
        if (!checkCsrfOrigin(req)) {
            return NextResponse.json({ error: '403: Cross-origin request rejected' }, { status: 403 });
        }
        const authCheck = await verifyAdminSession();
        if (!authCheck.ok) {
            return NextResponse.json({ error: authCheck.error }, { status: authCheck.status });
        }
        if (!checkRateLimit(req)) {
            return NextResponse.json(
                { error: 'Too many delete requests. Please wait a minute and try again.' },
                { status: 429 }
            );
        }
        let body: { url?: unknown };
        try {
            body = await req.json();
        } catch {
            return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
        }
        const url = body?.url;
        if (!url || typeof url !== 'string' || !url.startsWith('/uploads/')) {
            return NextResponse.json({ error: 'Invalid upload URL' }, { status: 400 });
        }
        const deleted = await deleteUploadedFile(url);
        return NextResponse.json({ deleted });
    } catch (error: unknown) {
        console.error('Error deleting uploaded file in admin:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
