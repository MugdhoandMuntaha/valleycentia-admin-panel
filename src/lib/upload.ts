import { validateVideoUploadCandidate } from './heroSlideVideoUtils';

export interface UploadedMediaInfo {
    url: string;
    name: string;
    size: number;
    mimeType?: string;
}

export interface UploadVideoOptions {
    onProgress?: (percent: number) => void;
    signal?: AbortSignal;
}

export async function uploadFile(file: File): Promise<string> {
    const formData = new FormData();
    formData.append('file', file);

    const res = await fetch('/api/upload', {
        method: 'POST',
        body: formData,
    });

    const data = await res.json().catch(() => ({} as { error?: string; url?: string }));
    if (!res.ok || !data?.url) {
        throw new Error(data?.error || `Failed to upload image (${res.status})`);
    }

    return data.url;
}

/**
 * Uploads an MP4 (H.264) or WebM video with client-side pre-flight validation,
 * real-time progress reporting (0–100%), and AbortSignal cancellation.
 */
export function uploadVideoFile(
    file: File,
    options: UploadVideoOptions = {}
): Promise<UploadedMediaInfo> {
    const precheck = validateVideoUploadCandidate(file);
    if (!precheck.valid) {
        return Promise.reject(new Error(precheck.error || 'Invalid video file'));
    }

    return new Promise<UploadedMediaInfo>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        const formData = new FormData();
        formData.append('file', file);
        formData.append('mediaType', 'video');

        if (options.signal) {
            if (options.signal.aborted) {
                reject(new Error('Upload cancelled'));
                return;
            }
            options.signal.addEventListener(
                'abort',
                () => {
                    xhr.abort();
                },
                { once: true }
            );
        }

        xhr.upload.addEventListener('progress', (event) => {
            if (event.lengthComputable && options.onProgress) {
                const pct = Math.min(99, Math.max(1, Math.round((event.loaded / event.total) * 100)));
                options.onProgress(pct);
            }
        });

        xhr.addEventListener('load', () => {
            try {
                const payload = JSON.parse(xhr.responseText || '{}');
                if (xhr.status >= 200 && xhr.status < 300 && payload.url) {
                    options.onProgress?.(100);
                    resolve({
                        url: payload.url,
                        name: payload.name || file.name,
                        size: typeof payload.size === 'number' ? payload.size : file.size,
                        mimeType: payload.mimeType || file.type || 'video/mp4',
                    });
                } else {
                    reject(new Error(payload.error || `Upload failed (${xhr.status})`));
                }
            } catch {
                reject(new Error(`Upload failed (${xhr.status})`));
            }
        });

        xhr.addEventListener('error', () => {
            reject(new Error('Network error while uploading video. Please try again.'));
        });

        xhr.addEventListener('abort', () => {
            reject(new Error('Upload cancelled'));
        });

        xhr.open('POST', '/api/upload', true);
        xhr.send(formData);
    });
}

export async function deleteUploadedMedia(url: string): Promise<boolean> {
    if (!url || !url.startsWith('/uploads/')) return false;
    try {
        const res = await fetch('/api/upload', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url }),
        });
        if (!res.ok) return false;
        const data = await res.json();
        return Boolean(data.deleted);
    } catch {
        return false;
    }
}
