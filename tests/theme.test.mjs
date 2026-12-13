import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    DEFAULT_PANEL_THEME,
    PANEL_THEME_INIT_SCRIPT,
    PANEL_THEME_STORAGE_KEY,
    applyPanelTheme,
    normalizePanelTheme,
} from '../src/lib/theme.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, 'src', rel), 'utf8');

function relativeLuminance(hex) {
    const clean = hex.replace('#', '');
    const r = parseInt(clean.slice(0, 2), 16) / 255;
    const g = parseInt(clean.slice(2, 4), 16) / 255;
    const b = parseInt(clean.slice(4, 6), 16) / 255;
    const toLinear = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(hex1, hex2) {
    const l1 = relativeLuminance(hex1);
    const l2 = relativeLuminance(hex2);
    const lighter = Math.max(l1, l2);
    const darker = Math.min(l1, l2);
    return (lighter + 0.05) / (darker + 0.05);
}

function extractLightThemeTokens(css) {
    const match = css.match(/html\[data-theme="light"\]\s*\{([\s\S]*?)\}/);
    assert.ok(match, 'Light theme block must exist in globals.css');
    const tokens = {};
    for (const line of match[1].split('\n')) {
        const m = line.match(/(--[a-z0-9-]+)\s*:\s*([^;]+);/i);
        if (m) tokens[m[1]] = m[2].trim();
    }
    return tokens;
}

describe('Admin Panel Theme Architecture', () => {
    it('normalizes unknown themes safely and provides pre-paint init script', () => {
        assert.equal(DEFAULT_PANEL_THEME, 'dark');
        assert.equal(PANEL_THEME_STORAGE_KEY, 'valleycentia_panel_theme');
        assert.equal(normalizePanelTheme('light'), 'light');
        assert.equal(normalizePanelTheme('dark'), 'dark');
        assert.equal(normalizePanelTheme('sepia'), 'dark');
        assert.equal(normalizePanelTheme(undefined), 'dark');
        assert.ok(PANEL_THEME_INIT_SCRIPT.includes(PANEL_THEME_STORAGE_KEY));
        assert.ok(PANEL_THEME_INIT_SCRIPT.includes('dataset.theme'));
    });

    it('applies theme to DOM dataset and syncs localStorage', () => {
        const prevDoc = globalThis.document;
        const prevWin = globalThis.window;
        const storage = new Map();
        const events = [];

        const mockHtml = { dataset: {}, style: {} };
        globalThis.document = { documentElement: mockHtml };
        globalThis.window = {
            localStorage: {
                getItem: (k) => storage.get(k) ?? null,
                setItem: (k, v) => storage.set(k, v),
            },
            dispatchEvent: (ev) => events.push(ev),
        };

        try {
            applyPanelTheme('light', true);
            assert.equal(mockHtml.dataset.theme, 'light');
            assert.equal(mockHtml.style.colorScheme, 'light');
            assert.equal(storage.get(PANEL_THEME_STORAGE_KEY), 'light');
            assert.equal(events.length, 1);

            applyPanelTheme('dark', true);
            assert.equal(mockHtml.dataset.theme, 'dark');
            assert.equal(mockHtml.style.colorScheme, 'dark');
            assert.equal(storage.get(PANEL_THEME_STORAGE_KEY), 'dark');
        } finally {
            globalThis.document = prevDoc;
            globalThis.window = prevWin;
        }
    });

    it('enforces accessible WCAG AA contrast across all light-theme tokens', () => {
        const css = readSrc('app/globals.css');
        const light = extractLightThemeTokens(css);

        assert.ok(contrastRatio(light['--color-text-primary'], light['--color-bg']) >= 12);
        assert.ok(contrastRatio(light['--color-text-primary'], light['--color-bg-secondary']) >= 14);
        assert.ok(contrastRatio(light['--color-text-secondary'], light['--color-bg-secondary']) >= 7);
        assert.ok(contrastRatio(light['--color-text-muted'], light['--color-bg-secondary']) >= 4.5);
        assert.ok(contrastRatio(light['--color-text-accent'], light['--color-bg-secondary']) >= 5);
        assert.ok(contrastRatio(light['--color-accent-contrast'], light['--color-accent']) >= 6.5);
        assert.ok(contrastRatio(light['--color-info-text'], light['--color-bg-secondary']) >= 4.5);
        assert.ok(contrastRatio(light['--color-success-text'], light['--color-bg-secondary']) >= 4.5);
        assert.ok(contrastRatio(light['--color-warning-text'], light['--color-bg-secondary']) >= 4.5);
        assert.ok(contrastRatio(light['--color-danger-text'], light['--color-bg-secondary']) >= 4.5);
    });

    it('mounts ThemeToggle and pre-paint script in admin & root layouts', () => {
        const rootLayout = readSrc('app/layout.tsx');
        const adminLayout = readSrc('app/admin/layout.tsx');
        assert.ok(rootLayout.includes('PANEL_THEME_INIT_SCRIPT'));
        assert.ok(rootLayout.includes('suppressHydrationWarning'));
        assert.ok(adminLayout.includes('<ThemeToggle />'));
    });

    it('has zero hardcoded light-mode white-on-white or unreadable pastel regressions', () => {
        const filesToCheck = [
            'app/admin/layout.tsx',
            'app/admin/users/page.tsx',
            'app/admin/brands/page.tsx',
            'app/admin/sections/page.tsx',
            'app/admin/navigation/page.tsx',
            'app/admin/hero-slides/page.tsx',
            'app/admin/promo-banners/page.tsx',
            'app/admin/products/page.tsx',
            'app/admin/settings/page.tsx',
            'components/admin/ProductForm.tsx',
        ];
        for (const rel of filesToCheck) {
            const content = readSrc(rel);
            assert.equal(content.includes("color: '#fca5a5'"), false, `${rel} still contains #fca5a5`);
            assert.equal(content.includes("color: '#fecaca'"), false, `${rel} still contains #fecaca`);
            assert.equal(content.includes("color: '#fbbf24'"), false, `${rel} still contains #fbbf24`);
            assert.equal(content.includes("color: '#facc15'"), false, `${rel} still contains #facc15`);
        }
        const usersPage = readSrc('app/admin/users/page.tsx');
        assert.equal(usersPage.includes("borderRadius: 4, color: '#fff'"), false, 'users/page.tsx suspend input must not use #fff');
    });
});
