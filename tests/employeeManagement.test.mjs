import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    canAccessAdminRoute,
    canAccessOmsRoute,
    EMPLOYEE_POST_PRESETS,
    generateBaseUsername,
    generateRandomSixDigitPassword,
    getFirstPermittedAdminRoute,
    getFirstPermittedOmsRoute,
    getPermittedStaffOrderTabs,
    hasAdminPanelAccess,
    hasMainOmsAccess,
    hasStaffOmsAccess,
    resolveUniqueUsername,
    sanitizeStaffPermissions,
    STAFF_PERMISSION_CATALOG,
    STAFF_PERMISSION_GROUPS,
} from '../src/lib/staffPermissions.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, 'src', rel), 'utf8');

describe('Admin Panel — Employee Management & Credentials', () => {
    it('generates normalized lowercase dot-separated usernames from employee names and resolves collisions', () => {
        assert.equal(generateBaseUsername('Rahim Uddin'), 'rahim.uddin');
        assert.equal(generateBaseUsername('  Md. Tariqul   Islam! '), 'md.tariqul.islam');
        assert.equal(generateBaseUsername('José María'), 'jose.maria');
        assert.equal(generateBaseUsername('---'), 'staff');

        const existing = ['rahim.uddin', 'rahim.uddin2'];
        assert.equal(resolveUniqueUsername('Rahim Uddin', existing), 'rahim.uddin3');
        assert.equal(resolveUniqueUsername('Karim Mia', existing), 'karim.mia');
    });

    it('generates cryptographically random 6-digit numeric passwords', () => {
        const samples = new Set();
        for (let i = 0; i < 25; i++) {
            const pw = generateRandomSixDigitPassword();
            assert.match(pw, /^\d{6}$/, `Expected 6 numeric digits, got "${pw}"`);
            const num = Number(pw);
            assert.ok(num >= 100000 && num <= 999999);
            samples.add(pw);
        }
        assert.ok(samples.size > 1, 'Random 6-digit generator should produce varying passwords');
    });

    it('enforces 57-key multi-panel permission catalog, 6 groups, 6 presets, and superControl opt-in defaults', () => {
        assert.equal(STAFF_PERMISSION_GROUPS.length, 6);
        assert.equal(STAFF_PERMISSION_CATALOG.length, 57);
        assert.equal(EMPLOYEE_POST_PRESETS.length, 6);
        assert.ok(STAFF_PERMISSION_CATALOG.some((p) => p.key === 'orders:edit_items'));
        for (const postName of ['Call Confirmation Executive', 'Full Fulfillment Executive', 'OMS Shift Supervisor']) {
            const preset = EMPLOYEE_POST_PRESETS.find((p) => p.post === postName);
            assert.ok(preset?.permissions.includes('orders:edit_items'), `${postName} should include orders:edit_items`);
        }

        const superControlKeys = ['orders:delete', 'admin:employees_manage', 'admin:settings'];
        for (const key of superControlKeys) {
            const def = STAFF_PERMISSION_CATALOG.find((p) => p.key === key);
            assert.ok(def?.superControl, `${key} should be marked superControl`);
            assert.equal(
                EMPLOYEE_POST_PRESETS.every((p) => !p.permissions.includes(key)),
                true,
                `${key} must remain unchecked by default across all presets`
            );
        }

        const basicPresets = EMPLOYEE_POST_PRESETS.slice(0, 3);
        assert.equal(
            basicPresets.every((p) => !p.permissions.includes('orders:tab_unassigned')),
            true,
            'orders:tab_unassigned must stay off in basic fulfillment presets'
        );
        assert.equal(
            basicPresets.every(
                (p) => !p.permissions.includes('orders:view_all_store') && !p.permissions.includes('oms:parcel_scan')
            ),
            true,
            'orders:view_all_store and oms:parcel_scan must stay off in basic fulfillment presets'
        );

        assert.deepEqual(sanitizeStaffPermissions(['invalid_perm', 'courier:book']), [
            'orders:view',
            'courier:book',
        ]);
        assert.deepEqual(sanitizeStaffPermissions(['orders:tab_processing', 'orders:tab_shipped']), [
            'orders:view',
            'orders:tab_processing',
            'orders:tab_shipped',
        ]);
        assert.deepEqual(sanitizeStaffPermissions(['admin:products_manage']), [
            'admin:products_view',
            'admin:products_manage',
        ]);
        assert.deepEqual(sanitizeStaffPermissions(['admin:users_manage']), [
            'admin:users_view',
            'admin:users_manage',
        ]);
        assert.deepEqual(sanitizeStaffPermissions(null), ['orders:view']);
    });

    it('computes panel access, Staff OMS order status tabs, and dynamic Admin / OMS route authorization cleanly', () => {
        assert.equal(hasStaffOmsAccess(['admin:products_view']), false);
        assert.equal(hasAdminPanelAccess(['admin:products_view']), true);
        assert.equal(hasMainOmsAccess(['oms:couriers']), true);
        assert.equal(hasMainOmsAccess(['orders:view', 'parcel:scan', 'courier:book']), false);
        assert.equal(hasMainOmsAccess(['oms:parcel_scan']), true);

        assert.deepEqual(
            getPermittedStaffOrderTabs(['orders:tab_processing', 'orders:tab_shipped'], 'staff'),
            ['processing', 'shipped']
        );
        assert.deepEqual(getPermittedStaffOrderTabs([], 'staff'), []);
        const defaultOrdersViewTabs = getPermittedStaffOrderTabs(['orders:view'], 'staff');
        assert.equal(defaultOrdersViewTabs.length, 18);
        assert.equal(defaultOrdersViewTabs.includes('unassigned'), false);
        assert.equal(getPermittedStaffOrderTabs([], 'admin').length, 19);
        assert.equal(getPermittedStaffOrderTabs([], 'superadmin').length, 19);

        assert.equal(canAccessAdminRoute(['admin:products_view'], '/admin/products'), true);
        assert.equal(canAccessAdminRoute(['admin:products_view'], '/admin/products/new'), false);
        assert.equal(canAccessAdminRoute(['admin:products_manage'], '/admin/products/new'), true);
        assert.equal(canAccessAdminRoute(['admin:products_view'], '/admin/settings'), false);
        assert.equal(getFirstPermittedAdminRoute(['admin:coupons']), '/admin/coupons');

        assert.equal(canAccessOmsRoute(['parcel:scan'], '/admin/orders/scan'), false);
        assert.equal(canAccessOmsRoute(['oms:parcel_scan'], '/admin/orders/scan'), true);
        assert.equal(canAccessOmsRoute(['parcel:scan'], '/admin/orders'), false);
        assert.equal(canAccessOmsRoute(['oms:incomplete_carts'], '/admin/incomplete'), true);
        assert.equal(canAccessOmsRoute(['oms:sales_reports'], '/admin/analytics'), true);
        assert.equal(canAccessOmsRoute(['oms:notifications'], '/admin/settings/notifications'), true);
        assert.equal(getFirstPermittedOmsRoute(['oms:sales_reports']), '/admin/analytics');
    });

    it('wires Employees link, adminQueries RBAC, grouped modal UI, and OmsAgent parity cleanly', () => {
        const layoutSrc = readSrc('app/admin/layout.tsx');
        const queriesSrc = readSrc('lib/db/adminQueries.ts');
        const employeesPageSrc = readSrc('app/admin/employees/page.tsx');

        assert.ok(layoutSrc.includes("href: '/admin/employees'"));
        assert.ok(layoutSrc.includes('canAccessAdminRoute'));
        assert.ok(queriesSrc.includes('export async function getAdminEmployees'));
        assert.ok(queriesSrc.includes('export async function createAdminEmployee'));
        assert.ok(queriesSrc.includes('export async function updateAdminEmployee'));
        assert.ok(queriesSrc.includes('export async function resetAdminEmployeePassword'));
        assert.ok(queriesSrc.includes('export async function toggleAdminEmployeeStatus'));
        assert.ok(queriesSrc.includes("assertAdmin('admin:employees_manage')"));
        assert.ok(employeesPageSrc.includes('EMPLOYEE_POST_PRESETS'));
        assert.ok(employeesPageSrc.includes('STAFF_PERMISSION_GROUPS'));
    });
});
