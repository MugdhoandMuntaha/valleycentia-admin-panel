import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, 'src', rel), 'utf8');

describe('Bidirectional Price Sync (Admin Panel <-> OMS <-> Storefront)', () => {
    it('separates Selling Price (base_price) from Purchase/Cost Price (cost_price) in ProductForm', () => {
        const formSrc = readSrc('components/admin/ProductForm.tsx');

        assert.ok(formSrc.includes('Selling Price (৳) *'));
        assert.ok(formSrc.includes('Purchase / Cost Price (৳)'));
        assert.ok(formSrc.includes('if ((form.base_price || 0) <= 0)'));
        assert.ok(formSrc.includes('placeholder="Sell (৳)"'));
        assert.ok(formSrc.includes('placeholder="Cost (৳)"'));

        // Must NOT overwrite form.base_price from form.cost_price via effect
        assert.equal(
            formSrc.includes('Auto-calculate base price (original price/MRP) when cost price or discount percentage changes'),
            false
        );
        assert.equal(formSrc.includes('base_price: product.compare_at_price || product.base_price'), false);
    });

    it('preserves variant costPrice, syncs productcosts, and notifies Storefront + OMS on save', () => {
        const queriesSrc = readSrc('lib/db/adminQueries.ts');
        const syncSrc = readSrc('lib/sync.ts');
        const revalidateSrc = readSrc('app/api/revalidate/route.ts');

        assert.ok(queriesSrc.includes('cost_price: s.costPrice ?? null'));
        assert.ok(queriesSrc.includes("collection('productcosts').updateOne"));
        assert.ok(queriesSrc.includes('notifyStorefront('));
        assert.ok(queriesSrc.includes('notifyOmsPanel('));

        assert.ok(syncSrc.includes('export async function notifyOmsPanel'));
        assert.ok(revalidateSrc.includes('REVALIDATE_SECRET'));
        assert.ok(revalidateSrc.includes('revalidatePath('));
    });

    it('displays size price range and per-size prices on the Admin Products table', () => {
        const productsPageSrc = readSrc('app/admin/products/page.tsx');

        assert.ok(productsPageSrc.includes('Purchase Cost: ৳'));
        assert.ok(productsPageSrc.includes('sz.price'));
    });
});
