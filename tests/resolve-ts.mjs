import { registerHooks } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');

function resolveWithExtensions(basePath) {
    const candidates = [
        basePath,
        `${basePath}.ts`,
        `${basePath}.tsx`,
        `${basePath}.mts`,
        `${basePath}.js`,
        `${basePath}.mjs`,
        path.join(basePath, 'index.ts'),
        path.join(basePath, 'index.tsx'),
        path.join(basePath, 'index.js'),
    ];
    for (const candidate of candidates) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            return pathToFileURL(candidate).href;
        }
    }
    return null;
}

registerHooks({
    resolve(specifier, context, nextResolve) {
        if (specifier.startsWith('@/')) {
            const target = path.join(SRC, specifier.slice(2));
            const resolved = resolveWithExtensions(target);
            if (resolved) {
                return { url: resolved, shortCircuit: true };
            }
        }
        if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:')) {
            const parentDir = path.dirname(fileURLToPath(context.parentURL));
            const target = path.resolve(parentDir, specifier);
            const resolved = resolveWithExtensions(target);
            if (resolved) {
                return { url: resolved, shortCircuit: true };
            }
        }
        return nextResolve(specifier, context);
    },
});
