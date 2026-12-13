import { validateHeroImageUrl, validateHeroVideoUrl } from './heroSlideVideoUtils';

export const PROMO_BANNER_MEDIA_REQUIRED_MESSAGE = 'Add an image or a video.';

export function isValidBannerLink(url: string | null | undefined): boolean {
    if (!url) return true;
    const trimmed = url.trim();
    if (!trimmed) return true;
    if (/[\u0000-\u001F\u007F\\]/.test(trimmed) || trimmed.startsWith('//')) {
        return false;
    }
    return trimmed.startsWith('/') || trimmed.startsWith('https://');
}

export function validatePromoBannerMedia(media: {
    image_url?: string | null;
    mobile_image_url?: string | null;
    video_url?: string | null;
    video_poster_url?: string | null;
}): {
    valid: boolean;
    error: string | null;
    normalized: {
        image_url: string | null;
        mobile_image_url: string | null;
        video_url: string | null;
        video_poster_url: string | null;
    };
} {
    const desktopCheck = validateHeroImageUrl(media.image_url, 'Desktop image');
    const mobileCheck = validateHeroImageUrl(media.mobile_image_url, 'Mobile image');
    const videoCheck = validateHeroVideoUrl(media.video_url);
    const posterCheck = validateHeroImageUrl(media.video_poster_url, 'Video poster image');

    const normalized = {
        image_url: desktopCheck.normalized,
        mobile_image_url: mobileCheck.normalized,
        video_url: videoCheck.normalized,
        video_poster_url: posterCheck.normalized,
    };

    if (!desktopCheck.valid) return { valid: false, error: desktopCheck.error, normalized };
    if (!mobileCheck.valid) return { valid: false, error: mobileCheck.error, normalized };
    if (!videoCheck.valid) return { valid: false, error: videoCheck.error, normalized };
    if (!posterCheck.valid) return { valid: false, error: posterCheck.error, normalized };

    if (!normalized.image_url && !normalized.mobile_image_url && !normalized.video_url) {
        return { valid: false, error: PROMO_BANNER_MEDIA_REQUIRED_MESSAGE, normalized };
    }
    return { valid: true, error: null, normalized };
}

