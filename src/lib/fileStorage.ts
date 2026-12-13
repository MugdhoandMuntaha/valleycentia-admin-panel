import fs from 'fs';
import path from 'path';
import { detectVideoMagicType } from './heroSlideVideoUtils';

export { detectVideoMagicType };

/**
 * Validates real binary signature (magic bytes) to prevent file extension spoofing.
 */
export function detectImageMagicType(buffer: Buffer): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (buffer.length < 12) return null;
  // JPEG: FF D8 FF
  if (buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47 &&
    buffer[4] === 0x0D && buffer[5] === 0x0A && buffer[6] === 0x1A && buffer[7] === 0x0A
  ) {
    return 'image/png';
  }
  // WebP: RIFF (4 bytes) + file length (4 bytes) + WEBP (4 bytes)
  if (
    buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
    buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

/**
 * Sanitizes filename guarding against directory traversal and special chars.
 */
export function sanitizeFilename(name: string): string {
    const base = path.basename(name);
    return base.replace(/[^a-zA-Z0-9_\-.]/g, '_');
}

/**
 * Safely removes a file from the public/uploads directory.
 * Prevents directory traversal attacks by strictly using path.basename.
 */
export async function deleteUploadedFile(fileUrl: string | null | undefined): Promise<boolean> {
    if (!fileUrl || typeof fileUrl !== 'string' || !fileUrl.startsWith('/uploads/')) {
        return false;
    }

    const cleanUrl = fileUrl.split('?')[0].split('#')[0];
    const filename = path.basename(cleanUrl);
    if (!filename || filename === '.' || filename === '..' || filename.includes('/') || filename.includes('\\')) {
        return false;
    }

    const cwd = process.cwd();
    const possibleDirs = [
        path.resolve(/* turbopackIgnore: true */ cwd, 'public', 'uploads'),
        path.resolve(/* turbopackIgnore: true */ cwd, '..', 'storefront', 'public', 'uploads'),
    ];

    let deleted = false;
    for (const dir of possibleDirs) {
        try {
            const filePath = path.resolve(/* turbopackIgnore: true */ dir, filename);
            if (!filePath.startsWith(dir + path.sep)) continue;
            if (fs.existsSync(filePath)) {
                await fs.promises.unlink(filePath);
                deleted = true;
            }
        } catch (err) {
            console.warn(`[FileStorage] Could not delete ${filename} from ${dir}:`, err);
        }
    }

    return deleted;
}
