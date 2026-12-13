import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isUserAdmin, hasAdminPermission } from '../src/lib/authUtils.ts';
import { isValidBannerLink, validatePromoBannerMedia } from '../src/lib/promoBannerUtils.ts';
import { sanitizeNoSql } from '../src/lib/sanitize.ts';
import { normalizePhoneNumber, isValidPhoneNumber, maskPhoneNumber } from '../src/lib/phone.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, 'src', rel), 'utf8');

describe('Admin RBAC & Permission Checks', () => {
    it('allows admin and superadmin roles and blocks customer or suspended roles', () => {
        const origEmails = process.env.ADMIN_EMAILS;
        const origIds = process.env.ADMIN_USER_IDS;
        process.env.ADMIN_EMAILS = '';
        process.env.ADMIN_USER_IDS = '';
        try {
            assert.equal(isUserAdmin({ role: 'admin' }), true);
            assert.equal(isUserAdmin({ role: 'superadmin' }), true);
            assert.equal(isUserAdmin({ role: 'customer' }), false);
            assert.equal(isUserAdmin({ role: 'suspended' }), false);
            assert.equal(isUserAdmin({ role: null, email: null, userId: null }), false);
        } finally {
            process.env.ADMIN_EMAILS = origEmails;
            process.env.ADMIN_USER_IDS = origIds;
        }
    });

    it('enforces explicit permissions on admins while granting superadmins all permissions', () => {
        assert.equal(
            hasAdminPermission({ role: 'superadmin', permissions: ['view_customers'] }, 'anonymize_users'),
            true
        );
        assert.equal(
            hasAdminPermission({ role: 'admin', permissions: ['view_customers'] }, 'anonymize_users'),
            false
        );
        assert.equal(
            hasAdminPermission({ role: 'admin', permissions: ['view_customers', 'suspend_users'] }, 'suspend_users'),
            true
        );
        assert.equal(
            hasAdminPermission({ role: 'suspended', permissions: ['view_customers'] }, 'view_customers'),
            false
        );
    });
});

describe('Promo Banner Link & Media Validation', () => {
    it('rejects protocol-relative, backslash, control chars, and javascript URLs', () => {
        assert.equal(isValidBannerLink('/collections/hair'), true);
        assert.equal(isValidBannerLink('https://valleycentia.com/shop'), true);
        assert.equal(isValidBannerLink(''), true);
        assert.equal(isValidBannerLink('//evil.com'), false);
        assert.equal(isValidBannerLink('/foo\\bar'), false);
        assert.equal(isValidBannerLink('/foo\nbar'), false);
        assert.equal(isValidBannerLink('javascript:alert(1)'), false);
    });

    it('validates media URLs and rejects invalid poster or image schemes', () => {
        const ok = validatePromoBannerMedia({
            image_url: '/uploads/banner.webp',
            video_url: null,
        });
        assert.equal(ok.valid, true);

        const empty = validatePromoBannerMedia({});
        assert.equal(empty.valid, false);

        const badImage = validatePromoBannerMedia({
            image_url: 'javascript:alert(1)',
        });
        assert.equal(badImage.valid, false);

        const badPoster = validatePromoBannerMedia({
            image_url: '/uploads/banner.webp',
            video_poster_url: 'ftp://bad.example.com/poster.jpg',
        });
        assert.equal(badPoster.valid, false);
    });
});

describe('NoSQL Sanitizer & Phone Helpers', () => {
    it('strips MongoDB operators, dotted keys, and prototype pollution keys recursively', () => {
        const dirty = JSON.parse('{"email":"a@b.com","$ne":"x","nested":{"$gt":0,"a.b":1,"ok":true},"__proto__":{"polluted":true},"constructor":{"x":1}}');
        const clean = sanitizeNoSql(dirty);
        assert.equal(clean.email, 'a@b.com');
        assert.equal('$ne' in clean, false);
        assert.equal(Object.hasOwn(clean, '__proto__'), false);
        assert.equal(Object.hasOwn(clean, 'constructor'), false);
        assert.equal(clean.polluted, undefined);
        assert.deepEqual(clean.nested, { ok: true });
    });

    it('normalizes, validates, and masks Bangladesh & E.164 phone numbers', () => {
        assert.equal(normalizePhoneNumber('01712345678'), '+8801712345678');
        assert.equal(normalizePhoneNumber('+880 1812-345678'), '+8801812345678');
        assert.equal(isValidPhoneNumber('01912345678'), true);
        assert.equal(isValidPhoneNumber('12345'), false);
        assert.equal(maskPhoneNumber('01712345678'), '+880 17•• •••678');
    });
});

describe('Admin Panel Security & Bug Fix Regression Contracts', () => {
    it('hardens auth.ts against suspended accounts, email case mismatch, and OAuth escalation', () => {
        const authSrc = readSrc('lib/auth.ts');
        assert.match(authSrc, /isUserAdmin/);
        assert.match(authSrc, /user\.status === 'suspended'/);
        assert.doesNotMatch(authSrc, /token\.role = session\.role/);
        assert.doesNotMatch(authSrc, /await User\.create\(\{/);
    });

    it('sanitizes redirect parameter in auth/page.tsx and guards superadmin in admin layout', () => {
        const authPage = readSrc('app/auth/page.tsx');
        const adminLayout = readSrc('app/admin/layout.tsx');
        assert.match(authPage, /startsWith\('\/'\) && !rawRedirect\.startsWith\('\/\/'\)/);
        assert.match(adminLayout, /'superadmin'/);
    });

    it('enforces suspended checks, CSRF checks, and safe path containment across API routes & storage', () => {
        const fileStorage = readSrc('lib/fileStorage.ts');
        const uploadRoute = readSrc('app/api/upload/route.ts');
        const profileRoute = readSrc('app/api/auth/profile/route.ts');
        const usersRoute = readSrc('app/api/admin/users/route.ts');
        const guestsRoute = readSrc('app/api/admin/guests/route.ts');

        assert.match(fileStorage, /path\.resolve/);
        assert.match(uploadRoute, /checkRateLimit/);
        assert.match(uploadRoute, /crypto\.randomUUID\(\)/);
        assert.match(uploadRoute, /'suspended'/);
        assert.match(profileRoute, /sanitizeNoSql/);
        assert.match(profileRoute, /'suspended'/);
        assert.match(usersRoute, /checkCsrfOrigin/);
        assert.match(guestsRoute, /checkCsrfOrigin/);
    });

    it('guards adminQueries.ts read/write actions, queries.ts regex escaping & discount bounds, and ProductForm.tsx dirty/discount handling', () => {
        const adminQueries = readSrc('lib/db/adminQueries.ts');
        const queries = readSrc('lib/db/queries.ts');
        const productForm = readSrc('components/admin/ProductForm.tsx');

        assert.doesNotMatch(queries, /^['"]use server['"]/m);
        assert.match(queries, /escapedQuery/);
        assert.match(queries, /discountPercent < 100/);

        assert.match(adminQueries, /isValidMongoId/);
        assert.match(adminQueries, /isSafeNavHref/);
        assert.match(adminQueries, /toLowerCase\(\)\s*===\s*'suspended'/);
        assert.match(adminQueries, /toSafeIsoString/);
        const settingsFnSlice = adminQueries.slice(
            adminQueries.indexOf('export async function getAdminSiteSettings'),
            adminQueries.indexOf('export async function getAdminNavigationEnabled')
        );
        assert.match(settingsFnSlice, /toSafeIsoString/);
        assert.doesNotMatch(settingsFnSlice, /s\.updatedAt\.toISOString\(\)/);
        assert.doesNotMatch(adminQueries, /_id:\s*isValidMongoId\(guestIdOrPhone\) \? guestIdOrPhone : null/);

        assert.match(productForm, /setIsDirty\(false\)/);
        assert.doesNotMatch(productForm, /`\$\{groupImages\.length\} \/ 10 images`/);
    });
});
