import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, 'src', rel), 'utf8');

describe('Admin Panel Estimated Finish Time Wiring', () => {
    it('defines estimatedFinishDays and reorderRemindEarlyDays on Product model and size sub-schema', () => {
        const productModelSrc = readSrc('lib/models/Product.ts');
        assert.ok(productModelSrc.includes('estimatedFinishDays'));
        assert.ok(productModelSrc.includes('reorderRemindEarlyDays'));
    });

    it('wires estimated_finish_days and reorder_remind_early_days through adminQueries CRUD', () => {
        const queriesSrc = readSrc('lib/db/adminQueries.ts');
        assert.ok(queriesSrc.includes('estimated_finish_days'));
        assert.ok(queriesSrc.includes('reorder_remind_early_days'));
        assert.ok(queriesSrc.includes('estimatedFinishDays'));
        assert.ok(queriesSrc.includes('reorderRemindEarlyDays'));
    });

    it('renders the replenishment inputs and per-size Finish (d) override in ProductForm', () => {
        const formSrc = readSrc('components/admin/ProductForm.tsx');
        assert.ok(formSrc.includes('estimated_finish_days'));
        assert.ok(formSrc.includes('reorder_remind_early_days'));
        assert.ok(formSrc.includes('Estimated Finish Time (Days)'));
        assert.ok(formSrc.includes('Remind Early (Days Before Finish)'));
        assert.ok(formSrc.includes('Finish (d)'));
    });
});
