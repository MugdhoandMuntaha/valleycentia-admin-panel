export const MAX_VIDEO_SIZE_BYTES = 20 * 1024 * 1024; // 20 MB
export const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024;  // 5 MB
export const HERO_SLIDE_MEDIA_REQUIRED_MESSAGE = 'Add an image or a video.';

export type AllowedVideoMime = 'video/mp4' | 'video/webm';

const MP4_BRANDS = new Set([
    'isom',
    'iso2',
    'iso4',
    'iso5',
    'iso6',
    'mp41',
    'mp42',
    'avc1',
    'M4V ',
    'dash',
    'mmp4',
    'f4v ',
]);

/**
 * Inspects binary magic bytes to verify a real MP4 (ISO BMFF) or WebM container.
 * Never trusts file extensions or client-supplied MIME headers alone.
 */
export function detectVideoMagicType(buffer: Buffer | Uint8Array): AllowedVideoMime | null {
    if (!buffer || buffer.length < 12) return null;

    // 1. Explicitly reject text/script/executable signatures (SVG, HTML, XML, PDF, PE)
    const headAscii = Buffer.from(buffer.subarray(0, Math.min(buffer.length, 64)))
        .toString('utf8')
        .trimStart()
        .toLowerCase();
    if (
        headAscii.startsWith('<!doctype') ||
        headAscii.startsWith('<html') ||
        headAscii.startsWith('<svg') ||
        headAscii.startsWith('<?xml') ||
        headAscii.startsWith('<script') ||
        headAscii.startsWith('%pdf-') ||
        (buffer[0] === 0x4d && buffer[1] === 0x5a) // MZ executable
    ) {
        return null;
    }

    // 2. Check ISO Base Media File Format (MP4): bytes 4..7 === 'ftyp'
    if (
        buffer[4] === 0x66 && // 'f'
        buffer[5] === 0x74 && // 't'
        buffer[6] === 0x79 && // 'y'
        buffer[7] === 0x70    // 'p'
    ) {
        const boxSize = ((buffer[0] << 24) | (buffer[1] << 16) | (buffer[2] << 8) | buffer[3]) >>> 0;
        const maxScan = Math.min(buffer.length, Math.max(16, Math.min(boxSize || 64, 128)));

        const majorBrand = Buffer.from(buffer.subarray(8, 12)).toString('ascii');
        if (MP4_BRANDS.has(majorBrand)) {
            return 'video/mp4';
        }

        // Check compatible brands (starting at byte 16, 4 bytes each)
        for (let offset = 16; offset + 4 <= maxScan; offset += 4) {
            const compatBrand = Buffer.from(buffer.subarray(offset, offset + 4)).toString('ascii');
            if (MP4_BRANDS.has(compatBrand)) {
                return 'video/mp4';
            }
        }
        return null;
    }

    // 3. Check WebM (EBML header 1A 45 DF A3 followed by DocType "webm" within header)
    if (
        buffer.length >= 16 &&
        buffer[0] === 0x1a &&
        buffer[1] === 0x45 &&
        buffer[2] === 0xdf &&
        buffer[3] === 0xa3
    ) {
        const headerSlice = Buffer.from(buffer.subarray(0, Math.min(buffer.length, 96))).toString('binary').toLowerCase();
        if (headerSlice.includes('webm')) {
            return 'video/webm';
        }
    }

    return null;
}

/**
 * Formats byte count into human-readable KB / MB string.
 */
export function formatFileSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Validates a video file candidate (size + MIME/extension check for client pre-flight).
 */
export function validateVideoUploadCandidate(file: {
    name: string;
    size: number;
    type?: string;
}): { valid: boolean; error: string | null } {
    if (!file || typeof file.size !== 'number' || file.size <= 0) {
        return { valid: false, error: 'Selected video file is empty.' };
    }

    if (file.size > MAX_VIDEO_SIZE_BYTES) {
        return {
            valid: false,
            error: `Video size (${formatFileSize(file.size)}) exceeds the 20 MB maximum limit.`,
        };
    }

    const lowerName = (file.name || '').toLowerCase().trim();
    const hasValidExt = lowerName.endsWith('.mp4') || lowerName.endsWith('.webm');
    const mime = (file.type || '').toLowerCase().trim();
    const hasValidMime = !mime || mime === 'video/mp4' || mime === 'video/webm';

    if (!hasValidExt || !hasValidMime) {
        return {
            valid: false,
            error: 'Unsupported file format. Only MP4 (H.264) and WebM videos are allowed.',
        };
    }

    return { valid: true, error: null };
}

/**
 * Validates a direct or uploaded video URL for a hero slide.
 * Allows empty/null (optional), same-origin /uploads/*.mp4|*.webm, or https://*.mp4|*.webm.
 */
export function validateHeroVideoUrl(rawUrl: string | null | undefined): {
    valid: boolean;
    normalized: string | null;
    error: string | null;
} {
    const trimmed = (rawUrl || '').trim();
    if (!trimmed) {
        return { valid: true, normalized: null, error: null };
    }

    // Disallow control characters, backslashes, or protocol-relative URLs
    if (/[\u0000-\u001F\u007F\\]/.test(trimmed) || trimmed.startsWith('//')) {
        return { valid: false, normalized: null, error: 'Invalid video URL format.' };
    }

    // Case 1: Same-origin relative path
    if (trimmed.startsWith('/')) {
        if (trimmed.includes('..')) {
            return { valid: false, normalized: null, error: 'Path traversal is not allowed in video URL.' };
        }
        const cleanPath = trimmed.split('?')[0].split('#')[0].toLowerCase();
        if (!cleanPath.endsWith('.mp4') && !cleanPath.endsWith('.webm')) {
            return {
                valid: false,
                normalized: null,
                error: 'Video URL must point to a valid .mp4 or .webm file.',
            };
        }
        return { valid: true, normalized: trimmed, error: null };
    }

    // Case 2: Full URL (must be https:, or http://localhost / 127.0.0.1 in development)
    try {
        const parsed = new URL(trimmed);
        const isLocalDevHttp =
            parsed.protocol === 'http:' &&
            (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
        if (parsed.protocol !== 'https:' && !isLocalDevHttp) {
            return {
                valid: false,
                normalized: null,
                error: 'External video URLs must use HTTPS.',
            };
        }
        const pathnameLower = parsed.pathname.toLowerCase();
        if (!pathnameLower.endsWith('.mp4') && !pathnameLower.endsWith('.webm')) {
            return {
                valid: false,
                normalized: null,
                error: 'Video URL must end with .mp4 or .webm.',
            };
        }
        return { valid: true, normalized: trimmed, error: null };
    } catch {
        return {
            valid: false,
            normalized: null,
            error: 'Invalid video URL. Use a valid /uploads/... path or https://... URL ending in .mp4 or .webm.',
        };
    }
}

/**
 * Validates an optional image URL (desktop image, mobile image, or poster image).
 * Empty strings normalize to null. Filled values must be same-origin (/...) or https:// (or localhost in dev).
 */
export function validateHeroImageUrl(
    rawUrl: string | null | undefined,
    fieldLabel = 'Image'
): {
    valid: boolean;
    normalized: string | null;
    error: string | null;
} {
    const trimmed = (rawUrl || '').trim();
    if (!trimmed) {
        return { valid: true, normalized: null, error: null };
    }
    if (/[\u0000-\u001F\u007F\\]/.test(trimmed) || trimmed.startsWith('//')) {
        return { valid: false, normalized: null, error: `Invalid ${fieldLabel.toLowerCase()} URL.` };
    }
    if (trimmed.startsWith('/')) {
        if (trimmed.includes('..')) {
            return { valid: false, normalized: null, error: `Invalid ${fieldLabel.toLowerCase()} path.` };
        }
        return { valid: true, normalized: trimmed, error: null };
    }
    try {
        const parsed = new URL(trimmed);
        const isLocalDevHttp =
            parsed.protocol === 'http:' &&
            (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
        if (parsed.protocol !== 'https:' && !isLocalDevHttp) {
            return { valid: false, normalized: null, error: `${fieldLabel} URL must use HTTPS.` };
        }
        return { valid: true, normalized: trimmed, error: null };
    } catch {
        return { valid: false, normalized: null, error: `Invalid ${fieldLabel.toLowerCase()} URL.` };
    }
}

/**
 * Validates an optional video poster image URL.
 */
export function validateHeroPosterUrl(rawUrl: string | null | undefined): {
    valid: boolean;
    normalized: string | null;
    error: string | null;
} {
    return validateHeroImageUrl(rawUrl, 'Poster image');
}

export interface HeroSlideMediaInput {
    image_url?: string | null;
    mobile_image_url?: string | null;
    video_url?: string | null;
    mobile_video_url?: string | null;
    video_poster_url?: string | null;
}

export interface NormalizedHeroSlideMedia {
    image_url: string | null;
    mobile_image_url: string | null;
    video_url: string | null;
    mobile_video_url: string | null;
    video_poster_url: string | null;
}

/**
 * Shared client & server validation for Hero Slide media fields:
 * - Normalizes empty strings "" to null so "no image" / "no video" is stored consistently.
 * - Validates each filled field (URL format, HTTPS / same-origin, allowed video extensions).
 * - Requires at least one of (image_url, mobile_image_url, video_url, mobile_video_url).
 * - Returns status 422 with "Add an image or a video." when all media fields are empty.
 */
export function validateHeroSlideMedia(input: HeroSlideMediaInput): {
    valid: boolean;
    status: 200 | 422;
    error: string | null;
    mediaError: string | null;
    normalized: NormalizedHeroSlideMedia;
} {
    const desktopImgCheck = validateHeroImageUrl(input.image_url, 'Desktop image');
    const mobileImgCheck = validateHeroImageUrl(input.mobile_image_url, 'Mobile image');
    const videoCheck = validateHeroVideoUrl(input.video_url);
    const mobileVideoCheck = validateHeroVideoUrl(input.mobile_video_url);
    const posterCheck = validateHeroPosterUrl(input.video_poster_url);

    const normalized: NormalizedHeroSlideMedia = {
        image_url: desktopImgCheck.normalized,
        mobile_image_url: mobileImgCheck.normalized,
        video_url: videoCheck.normalized,
        mobile_video_url: mobileVideoCheck.normalized,
        video_poster_url: posterCheck.normalized,
    };

    if (!desktopImgCheck.valid) {
        return { valid: false, status: 422, error: desktopImgCheck.error, mediaError: null, normalized };
    }
    if (!mobileImgCheck.valid) {
        return { valid: false, status: 422, error: mobileImgCheck.error, mediaError: null, normalized };
    }
    if (!videoCheck.valid) {
        return { valid: false, status: 422, error: videoCheck.error, mediaError: null, normalized };
    }
    if (!mobileVideoCheck.valid) {
        return { valid: false, status: 422, error: mobileVideoCheck.error, mediaError: null, normalized };
    }
    if (!posterCheck.valid) {
        return { valid: false, status: 422, error: posterCheck.error, mediaError: null, normalized };
    }

    const hasAnyMedia = Boolean(
        normalized.image_url ||
        normalized.mobile_image_url ||
        normalized.video_url ||
        normalized.mobile_video_url
    );

    if (!hasAnyMedia) {
        return {
            valid: false,
            status: 422,
            error: HERO_SLIDE_MEDIA_REQUIRED_MESSAGE,
            mediaError: HERO_SLIDE_MEDIA_REQUIRED_MESSAGE,
            normalized,
        };
    }

    return {
        valid: true,
        status: 200,
        error: null,
        mediaError: null,
        normalized,
    };
}

/**
 * Appends #t=0.001 to a video URL if it doesn't already have a media fragment,
 * ensuring iOS Safari and desktop browsers decode and paint the first frame.
 */
export function appendFirstFrameFragment(videoUrl: string | null | undefined): string | null {
    const trimmed = (videoUrl || '').trim();
    if (!trimmed) return null;
    if (trimmed.includes('#')) return trimmed;
    return `${trimmed}#t=0.001`;
}

export interface HeroSlidePlaybackInput {
    videoUrl?: string | null;
    mobileVideoUrl?: string | null;
    imageUrl?: string | null;
    mobileImageUrl?: string | null;
    videoPosterUrl?: string | null;
    isMobileViewport: boolean;
    prefersReducedMotion: boolean;
    saveData: boolean;
    effectiveType?: string | null;
    hasVideoError: boolean;
}

export interface HeroSlidePlaybackDecision {
    shouldRenderVideo: boolean;
    activeVideoSrc: string | null;
    posterSrc: string;
    firstFrameVideoSrc: string | null;
    desktopImageSrc: string | null;
    mobileImageSrc: string | null;
}

/**
 * Resolves whether a storefront hero slide should play video or show the static poster/image/first-frame,
 * respecting prefers-reduced-motion, Save-Data / 2G connections, and error fallback across all 3 combinations:
 * 1. Image only
 * 2. Video only (no image)
 * 3. Both video and image
 */
export function resolveHeroSlidePlayback(input: HeroSlidePlaybackInput): HeroSlidePlaybackDecision {
    const cleanDesktopImg = (input.imageUrl || '').trim() || null;
    const cleanMobileImg = (input.mobileImageUrl || '').trim() || null;
    const cleanPoster = (input.videoPosterUrl || '').trim() || null;
    const cleanDesktopVideo = (input.videoUrl || '').trim() || null;
    const cleanMobileVideo = (input.mobileVideoUrl || '').trim() || null;

    const desktopImageSrc = cleanDesktopImg || cleanMobileImg || cleanPoster || null;
    const mobileImageSrc = cleanMobileImg || cleanDesktopImg || cleanPoster || null;

    const desktopPoster = cleanPoster || cleanDesktopImg || cleanMobileImg || '';
    const mobilePoster = cleanMobileImg || cleanPoster || cleanDesktopImg || '';
    const posterSrc = input.isMobileViewport ? mobilePoster : desktopPoster;

    const candidateVideo = input.isMobileViewport
        ? (cleanMobileVideo || cleanDesktopVideo || null)
        : (cleanDesktopVideo || cleanMobileVideo || null);

    const firstFrameVideoSrc =
        candidateVideo && !input.hasVideoError
            ? appendFirstFrameFragment(candidateVideo)
            : null;

    if (!candidateVideo || input.hasVideoError || input.prefersReducedMotion || input.saveData) {
        return {
            shouldRenderVideo: false,
            activeVideoSrc: null,
            posterSrc,
            firstFrameVideoSrc,
            desktopImageSrc,
            mobileImageSrc,
        };
    }

    const eff = (input.effectiveType || '').toLowerCase().trim();
    if (eff === 'slow-2g' || eff === '2g') {
        return {
            shouldRenderVideo: false,
            activeVideoSrc: null,
            posterSrc,
            firstFrameVideoSrc,
            desktopImageSrc,
            mobileImageSrc,
        };
    }

    const activeVideoSrc = posterSrc
        ? candidateVideo
        : (appendFirstFrameFragment(candidateVideo) || candidateVideo);

    return {
        shouldRenderVideo: true,
        activeVideoSrc,
        posterSrc,
        firstFrameVideoSrc,
        desktopImageSrc,
        mobileImageSrc,
    };
}
