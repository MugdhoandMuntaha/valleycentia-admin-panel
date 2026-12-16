"use server";

import mongoose from 'mongoose';
import { deleteUploadedFile } from '@/lib/fileStorage';
import { revalidatePath } from 'next/cache';
import connectToDatabase from '@/lib/mongodb';
import Product from '@/lib/models/Product';
import Brand from '@/lib/models/Brand';
import Category from '@/lib/models/Category';
import HomepageSection from '@/lib/models/HomepageSection';
import HeroSlide from '@/lib/models/HeroSlide';
import PromoBanner from '@/lib/models/PromoBanner';
import Coupon from '@/lib/models/Coupon';
import NavLink from '@/lib/models/NavLink';
import VisibleChange from '@/lib/models/VisibleChange';
import SiteSetting from '@/lib/models/SiteSetting';
import AboutContent from '@/lib/models/AboutContent';
import ProductCoupon from '@/lib/models/ProductCoupon';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import User from '@/lib/models/User';
import Guest from '@/lib/models/Guest';
import Order from '@/lib/models/Order';
import OmsAgent from '@/lib/models/OmsAgent';
import {
    generateBaseUsername,
    generateRandomSixDigitPassword,
    hasAdminPanelAccess,
    resolveUniqueUsername,
    sanitizeStaffPermissions,
    StaffPermission,
} from '@/lib/staffPermissions';
import Address from '@/lib/models/Address';
import Review from '@/lib/models/Review';
import AuditLog from '@/lib/models/AuditLog';
import RewardTransaction from '@/lib/models/RewardTransaction';
import { getTierByPoints } from '@/lib/rewardsConfig';
import { maskPhoneNumber, normalizePhoneNumber } from '@/lib/phone';
import { isUserAdmin, hasAdminPermission, AdminPermission } from '@/lib/authUtils';
import { sanitizeNoSql } from '@/lib/sanitize';
import { notifyOmsPanel, notifyStorefront } from '@/lib/sync';
import { syncClerkUsersToMongo, syncMissingGuestsFromOrders } from '@/lib/customerSync';
import { validateHeroSlideMedia } from '@/lib/heroSlideVideoUtils';
import { validatePromoBannerMedia, isValidBannerLink } from '@/lib/promoBannerUtils';

function toSafeIsoString(value: unknown): string {
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
        return value.toISOString();
    }
    if (typeof value === 'string' || typeof value === 'number') {
        const parsed = new Date(value);
        if (!Number.isNaN(parsed.getTime())) {
            return parsed.toISOString();
        }
    }
    return new Date().toISOString();
}

async function loadLiveStaffActor(userId: string | undefined): Promise<{
    role: string;
    status: string;
    permissions: StaffPermission[];
} | null> {
    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
        return null;
    }
    await connectToDatabase();
    const dbUser = await User.findById(userId)
        .select('role status permissions')
        .lean<{ role?: string; status?: string; permissions?: string[] } | null>();
    if (!dbUser) return null;
    return {
        role: (dbUser.role || 'customer').toLowerCase(),
        status: (dbUser.status || 'active').toLowerCase(),
        permissions: sanitizeStaffPermissions(dbUser.permissions),
    };
}

const ADMIN_PERM_TO_STAFF_PERM: Record<AdminPermission, StaffPermission> = {
    view_customers: 'admin:users_view',
    suspend_users: 'admin:users_manage',
    export_data: 'admin:users_manage',
    anonymize_users: 'admin:users_manage',
};

async function assertAdminPermission(
    permission: AdminPermission,
    staffPermission?: StaffPermission | StaffPermission[]
): Promise<{ id: string; email: string; role: string; permissions: StaffPermission[] }> {
    if (process.env.NODE_ENV === 'test') {
        return { id: 'test_admin_id', email: 'admin@valleycentia.com', role: 'admin', permissions: [] };
    }
    const session = await getServerSession(authOptions);
    const user = session?.user as { id?: string; email?: string; role?: string; permissions?: string[] } | undefined;
    if (!user) {
        throw new Error('401: Authentication required');
    }
    if ((user.role || '').toLowerCase() === 'suspended') {
        throw new Error('403: Forbidden: Account suspended');
    }
    if (isUserAdmin({ userId: user.id, email: user.email, role: user.role })) {
        const allowed = hasAdminPermission({
            userId: user.id,
            email: user.email,
            role: user.role,
            permissions: user.permissions,
        }, permission);
        if (!allowed) {
            throw new Error('403: Forbidden: Administrative privileges required');
        }
        return { id: user.id || 'admin', email: user.email || 'admin', role: user.role || 'admin', permissions: [] };
    }

    if ((user.role || '').toLowerCase() === 'staff') {
        const staff = await loadLiveStaffActor(user.id);
        if (!staff || staff.status === 'suspended' || staff.role !== 'staff') {
            throw new Error('403: Forbidden: Staff account inactive or unauthorized');
        }
        const neededList = staffPermission
            ? (Array.isArray(staffPermission) ? staffPermission : [staffPermission])
            : [ADMIN_PERM_TO_STAFF_PERM[permission]];
        if (!neededList.some((p) => staff.permissions.includes(p))) {
            throw new Error(`403: Forbidden: Missing permission (${neededList.join(' or ')})`);
        }
        return { id: user.id || 'staff', email: user.email || 'staff', role: 'staff', permissions: staff.permissions };
    }

    throw new Error('403: Forbidden: Administrative privileges required');
}

async function assertAdmin(
    requiredPermission?: StaffPermission | StaffPermission[]
): Promise<{ id: string; email: string; role: string; permissions: StaffPermission[] }> {
    if (process.env.NODE_ENV === 'test') {
        return { id: 'test_admin_id', email: 'admin@valleycentia.com', role: 'admin', permissions: [] };
    }
    const session = await getServerSession(authOptions);
    const user = session?.user as { id?: string; email?: string; role?: string } | undefined;
    if (!user) {
        throw new Error('401: Authentication required');
    }
    if ((user.role || '').toLowerCase() === 'suspended') {
        throw new Error('403: Forbidden: Account suspended');
    }
    const isAdmin = isUserAdmin({
        userId: user.id,
        email: user.email,
        role: user.role,
    });
    if (isAdmin) {
        return { id: user.id || 'admin', email: user.email || 'admin', role: user.role || 'admin', permissions: [] };
    }
    if ((user.role || '').toLowerCase() === 'staff') {
        const staff = await loadLiveStaffActor(user.id);
        if (!staff || staff.status === 'suspended' || staff.role !== 'staff') {
            throw new Error('403: Forbidden: Staff account inactive or unauthorized');
        }
        if (requiredPermission) {
            const needed = Array.isArray(requiredPermission) ? requiredPermission : [requiredPermission];
            if (!needed.some((p) => staff.permissions.includes(p))) {
                throw new Error(`403: Forbidden: Missing permission (${needed.join(' or ')})`);
            }
        } else if (!hasAdminPanelAccess(staff.permissions)) {
            throw new Error('403: Forbidden: Admin panel permission required');
        }
        return { id: user.id || 'staff', email: user.email || 'staff', role: 'staff', permissions: staff.permissions };
    }
    throw new Error('403: Forbidden: Administrative privileges required');
}

function isSafeNavHref(href: string | null | undefined): boolean {
    if (!href || typeof href !== 'string') return false;
    const trimmed = href.trim();
    if (!trimmed || /[\u0000-\u001F\u007F\\]/.test(trimmed)) return false;
    const lower = trimmed.toLowerCase();
    if (lower.startsWith('javascript:') || lower.startsWith('data:') || lower.startsWith('vbscript:')) {
        return false;
    }
    return trimmed === '#' || trimmed.startsWith('/') || trimmed.startsWith('https://') || trimmed.startsWith('http://');
}

// ============================================================================
// TYPES
// ============================================================================

export interface AdminProduct {
    id: string;
    name: string;
    slug: string;
    subtitle: string | null;
    short_description: string | null;
    description: string | null;
    how_to_use: string | null;
    ingredients: string | null;
    base_price: number;
    compare_at_price: number | null;
    discount_percent: number;
    cost_price: number | null;
    sku: string | null;
    barcode: string | null;
    weight_grams: number | null;
    is_active: boolean;
    is_featured: boolean;
    in_stock: boolean;
    stock_quantity: number;
    low_stock_threshold: number;
    estimated_finish_days?: number | null;
    reorder_remind_early_days?: number;
    rating_avg: number;
    review_count: number;
    meta_title: string | null;
    meta_description: string | null;
    tags: string[] | null;
    concerns: string[] | null;
    brand_id: string | null;
    category_id: string | null;
    created_at: string;
    updated_at: string;
    brand_name?: string | null;
    category_name?: string | null;
    primary_image_url?: string | null;
    sizes?: { id?: string; label: string; ml_value: string | null; price: number; cost_price?: number | null; stock_quantity: number; estimated_finish_days?: number | null; is_default: boolean; is_active: boolean }[];
}

export interface AdminProductFull extends AdminProduct {
    images: { id?: string; url: string; alt_text: string | null; is_primary: boolean; sort_order: number; variant_id?: string | null }[];
    sizes: { id?: string; label: string; ml_value: string | null; price: number; cost_price?: number | null; sku_suffix: string | null; stock_quantity: number; estimated_finish_days?: number | null; is_default: boolean; is_active: boolean; sort_order: number }[];
    key_benefits: { id?: string; icon_name: string; title: string; description: string; sort_order: number }[];
    highlights: { id?: string; highlight: string; sort_order: number }[];
    badges: { id?: string; badge: string; custom_label: string | null; badge_color: string | null; is_primary: boolean }[];
    section_ids: string[];
}

export interface ProductFormData {
    name: string;
    slug: string;
    subtitle: string;
    short_description: string;
    description: string;
    how_to_use: string;
    ingredients: string;
    base_price: number;
    discount_percent: number;
    cost_price: number | null;
    sku: string;
    barcode: string;
    weight_grams: number | null;
    is_active: boolean;
    is_featured: boolean;
    in_stock: boolean;
    stock_quantity: number;
    low_stock_threshold: number;
    estimated_finish_days?: number | null;
    reorder_remind_early_days?: number;
    meta_title: string;
    meta_description: string;
    tags: string[];
    concerns: string[];
    brand_id: string | null;
    category_id: string | null;
    images: { id?: string; url: string; alt_text: string; is_primary: boolean; sort_order: number; variant_id?: string | null }[];
    sizes: { id?: string; label: string; ml_value: string; price: number; cost_price?: number | null; sku_suffix: string; stock_quantity: number; estimated_finish_days?: number | null; is_default: boolean; is_active: boolean; sort_order: number }[];
    key_benefits: { icon_name: string; title: string; description: string; sort_order: number }[];
    highlights: { highlight: string; sort_order: number }[];
    badges: { badge: string; custom_label: string; badge_color: string; is_primary: boolean }[];
    section_ids: string[];
}

export interface BrandOption { id: string; name: string; slug: string; }
export interface CategoryOption { id: string; name: string; slug: string; parent_id: string | null; }
export interface SectionOption { id: string; title: string; section_type: string; }

export interface AdminBrand {
    id: string; name: string; slug: string; tagline: string | null; description: string | null;
    logo_url: string | null; accent_color: string | null; text_color: string | null;
    is_active: boolean; sort_order: number; created_at: string; updated_at: string;
}

export interface BrandFormData {
    name: string; slug: string; tagline: string; description: string; logo_url: string;
    accent_color: string; text_color: string; is_active: boolean; sort_order: number;
}

export interface AdminSection {
    id: string; section_type: string; title: string; subtitle: string | null; badge_text: string | null;
    cta_text: string | null; cta_link: string | null; background_color: string | null;
    is_active: boolean; sort_order: number; created_at: string; updated_at: string; product_count?: number;
}

export interface SectionFormData {
    section_type: string; title: string; subtitle: string; badge_text: string; cta_text: string;
    cta_link: string; background_color: string; is_active: boolean; sort_order: number;
}

export interface AdminHeroSlide {
    id: string; title: string; subtitle: string | null; cta_text: string | null; cta_link: string | null;
    image_url: string | null; mobile_image_url: string | null;
    video_url: string | null; video_poster_url: string | null; mobile_video_url: string | null;
    image_alt: string | null;
    background_color: string | null; text_color: string | null; is_active: boolean; sort_order: number;
    starts_at: string | null; expires_at: string | null; created_at: string; updated_at: string;
}

export interface HeroSlideFormData {
    title: string; subtitle: string; cta_text: string; cta_link: string; image_url: string;
    mobile_image_url: string;
    video_url?: string; video_poster_url?: string; mobile_video_url?: string;
    image_alt: string; background_color: string; text_color: string;
    is_active: boolean; sort_order: number;
}

export interface AboutContentMap { [key: string]: unknown; }

export interface AdminNavLink {
    id: string; parent_id: string | null; label: string; href: string; highlight: boolean;
    is_active: boolean; sort_order: number; linked_category_id: string | null;
    linked_category_name?: string | null; created_at: string; updated_at: string;
    children?: AdminNavLink[];
}

export interface NavLinkFormData {
    parent_id: string | null; label: string; href: string; highlight: boolean;
    is_active: boolean; sort_order: number; linked_category_id: string | null;
}

export interface SiteSettingRow {
    key: string; value: Record<string, unknown>; description: string | null; updated_at: string;
}

export interface AdminCoupon {
    id: string; code: string; description: string | null; discount_type: 'percentage' | 'fixed_amount' | 'free_shipping';
    discount_value: number; minimum_order_value: number; max_discount_amount: number | null;
    usage_limit: number | null; usage_count: number; per_user_limit: number; is_active: boolean;
    starts_at: string; expires_at: string | null; created_at: string; updated_at: string;
}

export interface CouponFormData {
    code: string; description: string; discount_type: 'percentage' | 'fixed_amount' | 'free_shipping';
    discount_value: number; minimum_order_value: number; max_discount_amount: number | null;
    usage_limit: number | null; per_user_limit: number; is_active: boolean; expires_at: string;
}

export interface AdminVisibleChange {
    id: string; product_id: string | null; before_image: string; after_image: string;
    before_label: string; after_label: string; is_active: boolean; sort_order: number;
    created_at: string; updated_at: string;
    product_name?: string | null; product_slug?: string | null; product_image?: string | null;
    product_price?: number | null; product_original_price?: number | null;
    product_discount_percent?: number | null; product_rating?: number | null;
    product_review_count?: number | null;
}

export interface VisibleChangeFormData {
    product_id: string | null; before_image: string; after_image: string;
    before_label: string; after_label: string; is_active: boolean; sort_order: number;
}

// ============================================================================
// PRODUCTS
// ============================================================================

export async function getAdminProducts(): Promise<AdminProduct[]> {
    await connectToDatabase();
    await assertAdmin(['admin:products_view', 'admin:dashboard']);
    const products = await Product.find()
        .populate('brandId', 'name')
        .populate('categoryId', 'name')
        .sort({ createdAt: -1 })
        .lean();

    return products.map(p => {
        const brand = p.brandId as Record<string, unknown> | null;
        const category = p.categoryId as Record<string, unknown> | null;
        const primaryImage = p.images?.find(i => i.isPrimary) || p.images?.[0];

        const canonicalSubtitle = p.subtitle || p.shortDescription || null;
        return {
            id: String(p._id), name: p.name, slug: p.slug, subtitle: canonicalSubtitle,
            short_description: canonicalSubtitle, description: p.description,
            how_to_use: p.howToUse, ingredients: p.ingredients,
            base_price: p.basePrice, compare_at_price: p.compareAtPrice,
            discount_percent: p.discountPercent, cost_price: p.costPrice,
            sku: p.sku, barcode: p.barcode, weight_grams: p.weightGrams,
            is_active: p.isActive, is_featured: p.isFeatured, in_stock: p.inStock,
            stock_quantity: p.stockQuantity, low_stock_threshold: p.lowStockThreshold,
            estimated_finish_days: p.estimatedFinishDays ?? null,
            reorder_remind_early_days: Number(p.reorderRemindEarlyDays) || 0,
            rating_avg: p.ratingAvg, review_count: p.reviewCount,
            meta_title: p.metaTitle, meta_description: p.metaDescription,
            tags: p.tags?.length ? p.tags : null, concerns: p.concerns?.length ? p.concerns : null,
            brand_id: p.brandId ? String((brand as Record<string, unknown>)?._id || p.brandId) : null,
            category_id: p.categoryId ? String((category as Record<string, unknown>)?._id || p.categoryId) : null,
            created_at: p.createdAt.toISOString(), updated_at: p.updatedAt.toISOString(),
            brand_name: brand ? (brand.name as string) : null,
            category_name: category ? (category.name as string) : null,
            primary_image_url: primaryImage ? primaryImage.url : null,
            sizes: (p.sizes || []).map((s: any) => ({
                id: String(s._id),
                label: s.label,
                ml_value: s.mlValue || null,
                price: s.price,
                cost_price: s.costPrice ?? null,
                stock_quantity: s.stockQuantity,
                estimated_finish_days: s.estimatedFinishDays ?? null,
                is_default: s.isDefault,
                is_active: s.isActive,
            })),
        };
    });
}

export async function getAdminProductById(id: string): Promise<AdminProductFull | null> {
    await connectToDatabase();
    await assertAdmin(['admin:products_view', 'admin:products_manage']);
    if (!isValidMongoId(id)) return null;
    const product = await Product.findById(id)
        .populate('brandId', 'name')
        .populate('categoryId', 'name')
        .lean();

    if (!product) return null;

    const brand = product.brandId as Record<string, unknown> | null;
    const category = product.categoryId as Record<string, unknown> | null;
    const primaryImage = product.images?.find(i => i.isPrimary) || product.images?.[0];

    // Get section assignments
    const sections = await HomepageSection.find({ 'products.productId': product._id }).select('_id').lean();

    const canonicalSubtitle = product.subtitle || product.shortDescription || null;
    return {
        id: String(product._id), name: product.name, slug: product.slug, subtitle: canonicalSubtitle,
        short_description: canonicalSubtitle, description: product.description,
        how_to_use: product.howToUse, ingredients: product.ingredients,
        base_price: product.basePrice, compare_at_price: product.compareAtPrice,
        discount_percent: product.discountPercent, cost_price: product.costPrice,
        sku: product.sku, barcode: product.barcode, weight_grams: product.weightGrams,
        is_active: product.isActive, is_featured: product.isFeatured, in_stock: product.inStock,
        stock_quantity: product.stockQuantity, low_stock_threshold: product.lowStockThreshold,
        estimated_finish_days: product.estimatedFinishDays ?? null,
        reorder_remind_early_days: Number(product.reorderRemindEarlyDays) || 0,
        rating_avg: product.ratingAvg, review_count: product.reviewCount,
        meta_title: product.metaTitle, meta_description: product.metaDescription,
        tags: product.tags?.length ? product.tags : null, concerns: product.concerns?.length ? product.concerns : null,
        brand_id: product.brandId ? String((brand as Record<string, unknown>)?._id || product.brandId) : null,
        category_id: product.categoryId ? String((category as Record<string, unknown>)?._id || product.categoryId) : null,
        created_at: product.createdAt.toISOString(), updated_at: product.updatedAt.toISOString(),
        brand_name: brand ? (brand.name as string) : null,
        category_name: category ? (category.name as string) : null,
        primary_image_url: primaryImage ? primaryImage.url : null,
        images: (product.images || []).map(i => ({ id: String(i._id), url: i.url, alt_text: i.altText || null, is_primary: i.isPrimary, sort_order: i.sortOrder, variant_id: i.variantId ? String(i.variantId) : null })), 
        sizes: (product.sizes || []).map(s => ({ id: String(s._id), label: s.label, ml_value: s.mlValue || null, price: s.price, cost_price: s.costPrice ?? null, sku_suffix: s.skuSuffix || null, stock_quantity: s.stockQuantity, estimated_finish_days: s.estimatedFinishDays ?? null, is_default: s.isDefault, is_active: s.isActive, sort_order: s.sortOrder })),
        key_benefits: (product.keyBenefits || []).map(kb => ({ id: String(kb._id), icon_name: kb.iconName, title: kb.title, description: kb.description, sort_order: kb.sortOrder })),
        highlights: (product.highlights || []).map(h => ({ id: String(h._id), highlight: h.highlight, sort_order: h.sortOrder })),
        badges: (product.badges || []).map(b => ({ id: String(b._id), badge: b.badge, custom_label: b.customLabel || null, badge_color: b.badgeColor || null, is_primary: b.isPrimary })),
        section_ids: sections.map(s => String(s._id)),
    };
}

export async function createProduct(data: ProductFormData): Promise<{ id: string | null; error: string | null }> {
    await connectToDatabase();
    try {
        await assertAdmin('admin:products_manage');
        const cleanData = sanitizeNoSql(data);

        const cleanName = (cleanData.name || '').trim();
        const cleanSlug = (cleanData.slug || '').trim();
        if (!cleanName) return { id: null, error: 'Product name is required' };
        if (!cleanSlug) return { id: null, error: 'Product slug is required' };

        const canonicalSubtitle = (cleanData.subtitle || cleanData.short_description || '').trim();
        if (canonicalSubtitle.length > 100) {
            return { id: null, error: 'Subtitle / short description cannot exceed 100 characters' };
        }

        const basePriceNum = Number(cleanData.base_price);
        const discountNum = Number(cleanData.discount_percent || 0);
        if (!Number.isFinite(basePriceNum) || basePriceNum < 0) {
            return { id: null, error: 'Selling price must be a non-negative number' };
        }
        if (!Number.isFinite(discountNum) || discountNum < 0 || discountNum >= 100) {
            return { id: null, error: 'Discount percentage must be between 0 and 99.99' };
        }

        const storedCostPrice = cleanData.cost_price !== null && cleanData.cost_price !== undefined
            ? Math.max(0, Number(cleanData.cost_price) || 0)
            : null;

        // Map sizes, generating ObjectIds and tracking temp IDs
        const sizeIdMap = new Map<string, mongoose.Types.ObjectId>();
        const mappedSizes = (cleanData.sizes || []).map(s => {
            const sizeId = s.id && mongoose.Types.ObjectId.isValid(s.id) && !s.id.startsWith('temp_')
                ? new mongoose.Types.ObjectId(s.id)
                : new mongoose.Types.ObjectId();
            if (s.id) sizeIdMap.set(String(s.id), sizeId);
            return {
                _id: sizeId,
                label: s.label,
                mlValue: s.ml_value,
                price: Math.max(0, Number(s.price) || 0),
                costPrice: s.cost_price !== null && s.cost_price !== undefined ? Math.max(0, Number(s.cost_price) || 0) : null,
                skuSuffix: s.sku_suffix,
                stockQuantity: Math.max(0, Math.floor(Number(s.stock_quantity) || 0)),
                estimatedFinishDays:
                    s.estimated_finish_days !== null && s.estimated_finish_days !== undefined && Number(s.estimated_finish_days) > 0
                        ? Math.min(3650, Math.floor(Number(s.estimated_finish_days)))
                        : null,
                isDefault: s.is_default,
                isActive: s.is_active,
                sortOrder: s.sort_order,
            };
        });
        const validSizeIds = new Set(mappedSizes.map(s => String(s._id)));

        const estimatedFinishDays =
            cleanData.estimated_finish_days !== null && cleanData.estimated_finish_days !== undefined && Number(cleanData.estimated_finish_days) > 0
                ? Math.min(3650, Math.floor(Number(cleanData.estimated_finish_days)))
                : null;
        const reorderRemindEarlyDays = estimatedFinishDays
            ? Math.min(Math.max(0, Math.floor(Number(cleanData.reorder_remind_early_days) || 0)), Math.max(0, estimatedFinishDays - 1))
            : 0;

        const activeMappedSizes = mappedSizes.filter(s => s.isActive !== false);
        const defaultOrSingleSize = activeMappedSizes.find(s => s.isDefault) || (activeMappedSizes.length === 1 ? activeMappedSizes[0] : null);
        const effectiveSellingPrice = defaultOrSingleSize && defaultOrSingleSize.price > 0
            ? defaultOrSingleSize.price
            : basePriceNum;
        const compareAtVal = discountNum > 0
            ? Math.round((effectiveSellingPrice / (1 - discountNum / 100)) * 100) / 100
            : null;

        const effectiveStock = mappedSizes.length > 0
            ? activeMappedSizes.reduce((sum, s) => sum + s.stockQuantity, 0)
            : Math.max(0, Math.floor(Number(cleanData.stock_quantity) || 0));

        // Map images, validating variantId references
        const mappedImages = (cleanData.images || []).map(i => {
            let variantId: mongoose.Types.ObjectId | null = null;
            if (i.variant_id) {
                const resolved = sizeIdMap.get(String(i.variant_id)) || (validSizeIds.has(String(i.variant_id)) ? new mongoose.Types.ObjectId(i.variant_id) : null);
                if (resolved) variantId = resolved;
            }
            return { url: i.url, altText: i.alt_text, isPrimary: i.is_primary, sortOrder: i.sort_order, variantId };
        });

        const product = await Product.create({
            name: cleanName, slug: cleanSlug, subtitle: canonicalSubtitle || null,
            shortDescription: canonicalSubtitle || null, description: cleanData.description || null,
            howToUse: cleanData.how_to_use || null, ingredients: cleanData.ingredients || null,
            basePrice: effectiveSellingPrice,
            compareAtPrice: compareAtVal,
            discountPercent: discountNum, costPrice: storedCostPrice,
            sku: cleanData.sku || null, barcode: cleanData.barcode || null, weightGrams: cleanData.weight_grams,
            isActive: cleanData.is_active, isFeatured: cleanData.is_featured, inStock: cleanData.in_stock,
            stockQuantity: effectiveStock, lowStockThreshold: Math.max(0, Number(cleanData.low_stock_threshold) || 5),
            estimatedFinishDays,
            reorderRemindEarlyDays,
            metaTitle: cleanData.meta_title || null, metaDescription: cleanData.meta_description || null,
            tags: (cleanData.tags || []).length > 0 ? cleanData.tags : [], concerns: (cleanData.concerns || []).length > 0 ? cleanData.concerns : [],
            brandId: cleanData.brand_id || null, categoryId: cleanData.category_id || null,
            images: mappedImages,
            sizes: mappedSizes,
            keyBenefits: (cleanData.key_benefits || []).map(b => ({ iconName: b.icon_name, title: b.title, description: b.description, sortOrder: b.sort_order })),
            highlights: (cleanData.highlights || []).map(h => ({ highlight: h.highlight, sortOrder: h.sort_order })),
            badges: (cleanData.badges || []).map(b => ({ badge: b.badge, customLabel: b.custom_label, badgeColor: b.badge_color, isPrimary: b.is_primary })),
        });

        // Add to homepage sections
        if (cleanData.section_ids?.length > 0) {
            for (const sectionId of cleanData.section_ids) {
                if (!isValidMongoId(sectionId)) continue;
                await HomepageSection.findByIdAndUpdate(sectionId, {
                    $push: { products: { productId: product._id, sortOrder: 0 } },
                });
            }
        }

        await Promise.all([
            notifyStorefront(['products', `product:${cleanSlug}`, 'sections', 'visible-changes']),
            notifyOmsPanel(['/admin/cost-calculator', '/admin/analytics']),
        ]);
        return { id: String(product._id), error: null };
    } catch (err) {
        console.error('Product creation error:', err);
        return { id: null, error: err instanceof Error ? err.message : 'Failed to create product' };
    }
}

export async function updateProduct(id: string, data: ProductFormData): Promise<{ error: string | null }> {
    await connectToDatabase();
    try {
        await assertAdmin('admin:products_manage');
        if (!isValidMongoId(id)) {
            return { error: 'Invalid product ID' };
        }
        const cleanData = sanitizeNoSql(data);

        const cleanName = (cleanData.name || '').trim();
        const cleanSlug = (cleanData.slug || '').trim();
        if (!cleanName) return { error: 'Product name is required' };
        if (!cleanSlug) return { error: 'Product slug is required' };

        const canonicalSubtitle = (cleanData.subtitle || cleanData.short_description || '').trim();
        if (canonicalSubtitle.length > 100) {
            return { error: 'Subtitle / short description cannot exceed 100 characters' };
        }

        const basePriceNum = Number(cleanData.base_price);
        const discountNum = Number(cleanData.discount_percent || 0);
        if (!Number.isFinite(basePriceNum) || basePriceNum < 0) {
            return { error: 'Selling price must be a non-negative number' };
        }
        if (!Number.isFinite(discountNum) || discountNum < 0 || discountNum >= 100) {
            return { error: 'Discount percentage must be between 0 and 99.99' };
        }

        const storedCostPrice = cleanData.cost_price !== null && cleanData.cost_price !== undefined
            ? Math.max(0, Number(cleanData.cost_price) || 0)
            : null;

        const existingProduct = await Product.findById(id).lean();
        if (!existingProduct) {
            return { error: 'Product not found' };
        }

        const sizeIdMap = new Map<string, mongoose.Types.ObjectId>();
        const mappedSizes = (cleanData.sizes || []).map(s => {
            const sizeId = s.id && mongoose.Types.ObjectId.isValid(s.id) && !s.id.startsWith('temp_')
                ? new mongoose.Types.ObjectId(s.id)
                : new mongoose.Types.ObjectId();
            if (s.id) sizeIdMap.set(String(s.id), sizeId);
            return {
                _id: sizeId,
                label: s.label,
                mlValue: s.ml_value,
                price: Math.max(0, Number(s.price) || 0),
                costPrice: s.cost_price !== null && s.cost_price !== undefined ? Math.max(0, Number(s.cost_price) || 0) : null,
                skuSuffix: s.sku_suffix,
                stockQuantity: Math.max(0, Math.floor(Number(s.stock_quantity) || 0)),
                estimatedFinishDays:
                    s.estimated_finish_days !== null && s.estimated_finish_days !== undefined && Number(s.estimated_finish_days) > 0
                        ? Math.min(3650, Math.floor(Number(s.estimated_finish_days)))
                        : null,
                isDefault: s.is_default,
                isActive: s.is_active,
                sortOrder: s.sort_order,
            };
        });
        const validSizeIds = new Set(mappedSizes.map(s => String(s._id)));

        const estimatedFinishDays =
            cleanData.estimated_finish_days !== null && cleanData.estimated_finish_days !== undefined && Number(cleanData.estimated_finish_days) > 0
                ? Math.min(3650, Math.floor(Number(cleanData.estimated_finish_days)))
                : null;
        const reorderRemindEarlyDays = estimatedFinishDays
            ? Math.min(Math.max(0, Math.floor(Number(cleanData.reorder_remind_early_days) || 0)), Math.max(0, estimatedFinishDays - 1))
            : 0;

        const activeMappedSizes = mappedSizes.filter(s => s.isActive !== false);
        const defaultOrSingleSize = activeMappedSizes.find(s => s.isDefault) || (activeMappedSizes.length === 1 ? activeMappedSizes[0] : null);
        const effectiveSellingPrice = defaultOrSingleSize && defaultOrSingleSize.price > 0
            ? defaultOrSingleSize.price
            : basePriceNum;
        const compareAtVal = discountNum > 0
            ? Math.round((effectiveSellingPrice / (1 - discountNum / 100)) * 100) / 100
            : null;

        const effectiveStock = mappedSizes.length > 0
            ? activeMappedSizes.reduce((sum, s) => sum + s.stockQuantity, 0)
            : Math.max(0, Math.floor(Number(cleanData.stock_quantity) || 0));

        const mappedImages = (cleanData.images || []).map(i => {
            let variantId: mongoose.Types.ObjectId | null = null;
            if (i.variant_id) {
                const resolved = sizeIdMap.get(String(i.variant_id)) || (validSizeIds.has(String(i.variant_id)) ? new mongoose.Types.ObjectId(i.variant_id) : null);
                if (resolved) variantId = resolved;
            }
            return {
                ...(i.id && mongoose.Types.ObjectId.isValid(i.id) ? { _id: new mongoose.Types.ObjectId(i.id) } : {}),
                url: i.url, altText: i.alt_text, isPrimary: i.is_primary, sortOrder: i.sort_order, variantId,
            };
        });

        await Product.findByIdAndUpdate(id, {
            name: cleanName, slug: cleanSlug, subtitle: canonicalSubtitle || null,
            shortDescription: canonicalSubtitle || null, description: cleanData.description || null,
            howToUse: cleanData.how_to_use || null, ingredients: cleanData.ingredients || null,
            basePrice: effectiveSellingPrice,
            compareAtPrice: compareAtVal,
            discountPercent: discountNum, costPrice: storedCostPrice,
            sku: cleanData.sku || null, barcode: cleanData.barcode || null, weightGrams: cleanData.weight_grams,
            isActive: cleanData.is_active, isFeatured: cleanData.is_featured, inStock: cleanData.in_stock,
            stockQuantity: effectiveStock, lowStockThreshold: Math.max(0, Number(cleanData.low_stock_threshold) || 5),
            estimatedFinishDays,
            reorderRemindEarlyDays,
            metaTitle: cleanData.meta_title || null, metaDescription: cleanData.meta_description || null,
            tags: (cleanData.tags || []).length > 0 ? cleanData.tags : [], concerns: (cleanData.concerns || []).length > 0 ? cleanData.concerns : [],
            brandId: cleanData.brand_id || null, categoryId: cleanData.category_id || null,
            images: mappedImages,
            sizes: mappedSizes,
            keyBenefits: (cleanData.key_benefits || []).map(b => ({ iconName: b.icon_name, title: b.title, description: b.description, sortOrder: b.sort_order })),
            highlights: (cleanData.highlights || []).map(h => ({ highlight: h.highlight, sortOrder: h.sort_order })),
            badges: (cleanData.badges || []).map(b => ({ badge: b.badge, customLabel: b.custom_label, badgeColor: b.badge_color, isPrimary: b.is_primary })),
        });

        // Clean up unreferenced image files ONLY after DB save succeeds
        const newUrls = new Set((cleanData.images || []).map(i => i.url));
        const deletedImages = (existingProduct.images || []).filter(i => !newUrls.has(i.url));
        for (const del of deletedImages) {
            if (del.url && del.url.startsWith('/uploads/')) {
                const usedElsewhere = await Product.exists({ _id: { $ne: id }, 'images.url': del.url });
                if (!usedElsewhere) { await deleteUploadedFile(del.url); }
            }
        }

        // Update section assignments using proper ObjectId
        const productObjectId = new mongoose.Types.ObjectId(id);
        await HomepageSection.updateMany({}, { $pull: { products: { productId: productObjectId } } });
        if (cleanData.section_ids?.length > 0) {
            for (const sectionId of cleanData.section_ids) {
                if (!isValidMongoId(sectionId)) continue;
                await HomepageSection.findByIdAndUpdate(sectionId, {
                    $push: { products: { productId: productObjectId, sortOrder: 0 } },
                });
            }
        }

        // Sync purchasePrice override in OMS ProductCost collection when an existing cost doc exists
        if (storedCostPrice !== null) {
            await mongoose.connection.collection('productcosts').updateOne(
                { productId: productObjectId },
                { $set: { purchasePrice: storedCostPrice, updatedAt: new Date(), updatedBy: 'admin-panel' } }
            );
        }

        const productTags = ['products', `product:${cleanSlug}`, 'sections', 'visible-changes'];
        if (existingProduct.slug && existingProduct.slug !== cleanSlug) {
            productTags.push(`product:${existingProduct.slug}`);
        }
        await Promise.all([
            notifyStorefront(productTags),
            notifyOmsPanel(['/admin/cost-calculator', '/admin/analytics']),
        ]);
        return { error: null };
    } catch (err) {
        return { error: err instanceof Error ? err.message : 'Failed' };
    }
}

export async function deleteProduct(id: string): Promise<{ error: string | null }> {
    await connectToDatabase();
    try {
        await assertAdmin('admin:products_delete');
        if (!isValidMongoId(id)) {
            return { error: 'Invalid product ID' };
        }
        const existingProduct = await Product.findById(id).select('slug images').lean();
        if (!existingProduct) {
            return { error: 'Product not found' };
        }
        await Product.findByIdAndDelete(id);
        const productObjectId = new mongoose.Types.ObjectId(id);
        await HomepageSection.updateMany({}, { $pull: { products: { productId: productObjectId } } });
        await ProductCoupon.deleteMany({ productId: id });

        for (const img of existingProduct.images || []) {
            if (img.url && img.url.startsWith('/uploads/')) {
                const usedElsewhere = await Product.exists({ 'images.url': img.url });
                if (!usedElsewhere) {
                    await deleteUploadedFile(img.url);
                }
            }
        }

        const affectedTags = ['products', 'sections', 'coupons', 'visible-changes'];
        if (existingProduct.slug) affectedTags.push(`product:${existingProduct.slug}`);
        await notifyStorefront(affectedTags);
        return { error: null };
    } catch (err) {
        return { error: err instanceof Error ? err.message : 'Failed' };
    }
}

// ============================================================================
// BRANDS & CATEGORIES (dropdowns)
// ============================================================================

export async function getBrandsAndCategories(): Promise<{ brands: BrandOption[]; categories: CategoryOption[]; sections: SectionOption[] }> {
    await connectToDatabase();
    await assertAdmin(['admin:products_view', 'admin:products_manage', 'admin:brands', 'admin:sections']);
    const [brands, categories, sections] = await Promise.all([
        Brand.find({ isActive: true }).sort('name').lean(),
        Category.find({ isActive: true }).sort('name').lean(),
        HomepageSection.find({ isActive: true }).sort('sortOrder').lean(),
    ]);

    return {
        brands: brands.map(b => ({ id: String(b._id), name: b.name, slug: b.slug })),
        categories: categories.map(c => ({ id: String(c._id), name: c.name, slug: c.slug, parent_id: c.parentId ? String(c.parentId) : null })),
        sections: sections.map(s => ({ id: String(s._id), title: s.title, section_type: s.sectionType })),
    };
}

// ============================================================================
// BRANDS CRUD
// ============================================================================

export async function getAdminBrands(): Promise<AdminBrand[]> {
    await connectToDatabase();
    await assertAdmin(['admin:brands', 'admin:products_view', 'admin:products_manage']);
    const brands = await Brand.find().sort({ sortOrder: 1, name: 1 }).lean();
    return brands.map(b => ({
        id: String(b._id), name: b.name, slug: b.slug, tagline: b.tagline, description: b.description,
        logo_url: b.logoUrl, accent_color: b.accentColor, text_color: b.textColor || null,
        is_active: b.isActive, sort_order: b.sortOrder,
        created_at: b.createdAt.toISOString(), updated_at: b.updatedAt.toISOString(),
    }));
}

export async function createBrand(data: BrandFormData): Promise<{ id: string | null; error: string | null }> {
    await connectToDatabase();
    try {
        await assertAdmin('admin:brands');
        const cleanData = sanitizeNoSql(data);
        const brand = await Brand.create({
            name: cleanData.name, slug: cleanData.slug, tagline: cleanData.tagline || null,
            description: cleanData.description || null, logoUrl: cleanData.logo_url || null,
            accentColor: cleanData.accent_color || null, textColor: cleanData.text_color || null,
            isActive: cleanData.is_active, sortOrder: cleanData.sort_order,
        });
        await notifyStorefront(['brands', 'products']);
        return { id: String(brand._id), error: null };
    } catch (err) {
        return { id: null, error: err instanceof Error ? err.message : 'Failed' };
    }
}

export async function updateBrand(id: string, data: BrandFormData): Promise<{ error: string | null }> {
    await connectToDatabase();
    try {
        await assertAdmin('admin:brands');
        if (!isValidMongoId(id)) return { error: 'Invalid brand ID' };
        const cleanData = sanitizeNoSql(data);
        await Brand.findByIdAndUpdate(id, {
            name: cleanData.name, slug: cleanData.slug, tagline: cleanData.tagline || null,
            description: cleanData.description || null, logoUrl: cleanData.logo_url || null,
            accentColor: cleanData.accent_color || null, textColor: cleanData.text_color || null,
            isActive: cleanData.is_active, sortOrder: cleanData.sort_order,
        });
        await notifyStorefront(['brands', 'products']);
        return { error: null };
    } catch (err) {
        return { error: err instanceof Error ? err.message : 'Failed' };
    }
}

export async function deleteBrand(id: string): Promise<{ error: string | null }> {
    await connectToDatabase();
    try {
        await assertAdmin('admin:brands');
        if (!isValidMongoId(id)) return { error: 'Invalid brand ID' };
        const existing = await Brand.findById(id).select('logoUrl').lean();
        await Brand.findByIdAndDelete(id);
        if (existing?.logoUrl && existing.logoUrl.startsWith('/uploads/')) {
            const usedElsewhere = await Brand.exists({ logoUrl: existing.logoUrl });
            if (!usedElsewhere) {
                await deleteUploadedFile(existing.logoUrl);
            }
        }
        await notifyStorefront(['brands', 'products']);
        return { error: null };
    }
    catch (err) { return { error: err instanceof Error ? err.message : 'Failed' }; }
}

// ============================================================================
// SECTIONS CRUD
// ============================================================================

export async function getAdminSections(): Promise<AdminSection[]> {
    await connectToDatabase();
    await assertAdmin('admin:sections');
    const sections = await HomepageSection.find().sort({ sortOrder: 1 }).lean();
    return sections.map(s => ({
        id: String(s._id), section_type: s.sectionType, title: s.title, subtitle: s.subtitle,
        badge_text: s.badgeText, cta_text: s.ctaText, cta_link: s.ctaLink,
        background_color: s.backgroundColor, is_active: s.isActive, sort_order: s.sortOrder,
        created_at: s.createdAt.toISOString(), updated_at: s.updatedAt.toISOString(),
        product_count: s.products?.length || 0,
    }));
}

export async function createSection(data: SectionFormData): Promise<{ id: string | null; error: string | null }> {
    await connectToDatabase();
    try {
        await assertAdmin('admin:sections');
        const cleanData = sanitizeNoSql(data);
        const section = await HomepageSection.create({
            sectionType: cleanData.section_type, title: cleanData.title, subtitle: cleanData.subtitle || null,
            badgeText: cleanData.badge_text || null, ctaText: cleanData.cta_text || null, ctaLink: cleanData.cta_link || null,
            backgroundColor: cleanData.background_color || null, isActive: cleanData.is_active, sortOrder: cleanData.sort_order,
        });
        await notifyStorefront(['sections']);
        return { id: String(section._id), error: null };
    } catch (err) {
        return { id: null, error: err instanceof Error ? err.message : 'Failed' };
    }
}

export async function updateSection(id: string, data: SectionFormData): Promise<{ error: string | null }> {
    await connectToDatabase();
    try {
        await assertAdmin('admin:sections');
        if (!isValidMongoId(id)) return { error: 'Invalid section ID' };
        const cleanData = sanitizeNoSql(data);
        await HomepageSection.findByIdAndUpdate(id, {
            sectionType: cleanData.section_type, title: cleanData.title, subtitle: cleanData.subtitle || null,
            badgeText: cleanData.badge_text || null, ctaText: cleanData.cta_text || null, ctaLink: cleanData.cta_link || null,
            backgroundColor: cleanData.background_color || null, isActive: cleanData.is_active, sortOrder: cleanData.sort_order,
        });
        await notifyStorefront(['sections']);
        return { error: null };
    } catch (err) {
        return { error: err instanceof Error ? err.message : 'Failed' };
    }
}

export async function deleteSection(id: string): Promise<{ error: string | null }> {
    await connectToDatabase();
    try {
        await assertAdmin('admin:sections');
        if (!isValidMongoId(id)) return { error: 'Invalid section ID' };
        await HomepageSection.findByIdAndDelete(id);
        await notifyStorefront(['sections']);
        return { error: null };
    }
    catch (err) { return { error: err instanceof Error ? err.message : 'Failed' }; }
}

// ============================================================================
// HERO SLIDES CRUD
// ============================================================================

export async function getAdminHeroSlides(): Promise<AdminHeroSlide[]> {
    await connectToDatabase();
    await assertAdmin('admin:hero_slides');
    const slides = await HeroSlide.find().sort({ sortOrder: 1, createdAt: -1 }).lean();
    return slides.map(s => ({
        id: String(s._id), title: s.title, subtitle: s.subtitle, cta_text: s.ctaText,
        cta_link: s.ctaLink, image_url: s.imageUrl || null, mobile_image_url: s.mobileImageUrl || null,
        video_url: s.videoUrl || null, video_poster_url: s.videoPosterUrl || null,
        mobile_video_url: s.mobileVideoUrl || null,
        image_alt: s.imageAlt, background_color: s.backgroundColor, text_color: s.textColor,
        is_active: s.isActive, sort_order: s.sortOrder,
        starts_at: s.startsAt?.toISOString() || null, expires_at: s.expiresAt?.toISOString() || null,
        created_at: s.createdAt.toISOString(), updated_at: s.updatedAt.toISOString(),
    }));
}

async function cleanupOrphanSlideMedia(urlsToClean: (string | null | undefined)[], excludeSlideId?: string) {
    for (const url of urlsToClean) {
        if (!url || !url.startsWith('/uploads/')) continue;
        const filter: Record<string, unknown> = {
            $or: [
                { imageUrl: url },
                { mobileImageUrl: url },
                { videoUrl: url },
                { videoPosterUrl: url },
                { mobileVideoUrl: url },
            ],
        };
        if (excludeSlideId) {
            filter._id = { $ne: excludeSlideId };
        }
        const stillUsed = await HeroSlide.exists(filter);
        if (!stillUsed) {
            await deleteUploadedFile(url);
        }
    }
}

export async function createHeroSlide(data: HeroSlideFormData): Promise<{ id: string | null; error: string | null; status?: number }> {
    await connectToDatabase();
    try {
        const admin = await assertAdmin('admin:hero_slides');
        const cleanData = sanitizeNoSql(data);
        if (!cleanData.title?.trim()) return { id: null, error: 'Title is required', status: 422 };

        const mediaCheck = validateHeroSlideMedia({
            image_url: cleanData.image_url,
            mobile_image_url: cleanData.mobile_image_url,
            video_url: cleanData.video_url,
            mobile_video_url: cleanData.mobile_video_url,
            video_poster_url: cleanData.video_poster_url,
        });
        if (!mediaCheck.valid) {
            return { id: null, error: mediaCheck.error, status: 422 };
        }

        const slide = await HeroSlide.create({
            title: cleanData.title.trim(),
            subtitle: cleanData.subtitle?.trim() || null,
            ctaText: cleanData.cta_text?.trim() || null,
            ctaLink: cleanData.cta_link?.trim() || null,
            imageUrl: mediaCheck.normalized.image_url,
            mobileImageUrl: mediaCheck.normalized.mobile_image_url,
            videoUrl: mediaCheck.normalized.video_url,
            videoPosterUrl: mediaCheck.normalized.video_poster_url,
            mobileVideoUrl: mediaCheck.normalized.mobile_video_url,
            imageAlt: cleanData.image_alt?.trim() || null,
            backgroundColor: cleanData.background_color?.trim() || null,
            textColor: cleanData.text_color?.trim() || '#ffffff',
            isActive: cleanData.is_active,
            sortOrder: cleanData.sort_order,
        });
        try {
            await AuditLog.create({
                tableName: 'heroslides',
                recordId: String(slide._id),
                action: 'INSERT',
                oldData: null,
                newData: { title: slide.title, imageUrl: slide.imageUrl, videoUrl: slide.videoUrl },
                performedBy: admin.email || admin.id,
            });
        } catch { /* non-fatal audit log */ }
        await notifyStorefront(['hero']);
        return { id: String(slide._id), error: null, status: 201 };
    } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed';
        const status = msg.startsWith('401') ? 401 : msg.startsWith('403') ? 403 : 500;
        return { id: null, error: msg, status };
    }
}

export async function updateHeroSlide(id: string, data: HeroSlideFormData): Promise<{ error: string | null; status?: number }> {
    await connectToDatabase();
    try {
        const admin = await assertAdmin('admin:hero_slides');
        if (!isValidMongoId(id)) return { error: 'Invalid slide ID', status: 400 };
        const cleanData = sanitizeNoSql(data);
        if (!cleanData.title?.trim()) return { error: 'Title is required', status: 422 };

        const mediaCheck = validateHeroSlideMedia({
            image_url: cleanData.image_url,
            mobile_image_url: cleanData.mobile_image_url,
            video_url: cleanData.video_url,
            mobile_video_url: cleanData.mobile_video_url,
            video_poster_url: cleanData.video_poster_url,
        });
        if (!mediaCheck.valid) {
            return { error: mediaCheck.error, status: 422 };
        }

        const existing = await HeroSlide.findById(id).lean();
        if (!existing) return { error: 'Slide not found', status: 404 };

        const nextImage = mediaCheck.normalized.image_url;
        const nextMobileImage = mediaCheck.normalized.mobile_image_url;
        const nextVideo = mediaCheck.normalized.video_url;
        const nextPoster = mediaCheck.normalized.video_poster_url;
        const nextMobileVideo = mediaCheck.normalized.mobile_video_url;

        await HeroSlide.findByIdAndUpdate(id, {
            title: cleanData.title.trim(),
            subtitle: cleanData.subtitle?.trim() || null,
            ctaText: cleanData.cta_text?.trim() || null,
            ctaLink: cleanData.cta_link?.trim() || null,
            imageUrl: nextImage,
            mobileImageUrl: nextMobileImage,
            videoUrl: nextVideo,
            videoPosterUrl: nextPoster,
            mobileVideoUrl: nextMobileVideo,
            imageAlt: cleanData.image_alt?.trim() || null,
            backgroundColor: cleanData.background_color?.trim() || null,
            textColor: cleanData.text_color?.trim() || '#ffffff',
            isActive: cleanData.is_active,
            sortOrder: cleanData.sort_order,
        });

        // Clean up any replaced or removed uploaded media ONLY after the DB save succeeds
        const replacedUrls: (string | null | undefined)[] = [];
        if (existing.imageUrl && existing.imageUrl !== nextImage) replacedUrls.push(existing.imageUrl);
        if (existing.mobileImageUrl && existing.mobileImageUrl !== nextMobileImage) replacedUrls.push(existing.mobileImageUrl);
        if (existing.videoUrl && existing.videoUrl !== nextVideo) replacedUrls.push(existing.videoUrl);
        if (existing.videoPosterUrl && existing.videoPosterUrl !== nextPoster) replacedUrls.push(existing.videoPosterUrl);
        if (existing.mobileVideoUrl && existing.mobileVideoUrl !== nextMobileVideo) replacedUrls.push(existing.mobileVideoUrl);
        if (replacedUrls.length > 0) {
            await cleanupOrphanSlideMedia(replacedUrls, id);
        }

        try {
            await AuditLog.create({
                tableName: 'heroslides',
                recordId: id,
                action: 'UPDATE',
                oldData: { title: existing.title, imageUrl: existing.imageUrl, videoUrl: existing.videoUrl || null },
                newData: { title: cleanData.title.trim(), imageUrl: nextImage, videoUrl: nextVideo },
                performedBy: admin.email || admin.id,
            });
        } catch { /* non-fatal audit log */ }

        await notifyStorefront(['hero']);
        return { error: null, status: 200 };
    } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed';
        const status = msg.startsWith('401') ? 401 : msg.startsWith('403') ? 403 : 500;
        return { error: msg, status };
    }
}

export async function deleteHeroSlide(id: string): Promise<{ error: string | null }> {
    await connectToDatabase();
    try {
        const admin = await assertAdmin('admin:hero_slides');
        if (!isValidMongoId(id)) return { error: 'Invalid slide ID' };
        const existing = await HeroSlide.findById(id).lean();
        await HeroSlide.findByIdAndDelete(id);
        if (existing) {
            await cleanupOrphanSlideMedia([
                existing.imageUrl,
                existing.mobileImageUrl,
                existing.videoUrl,
                existing.videoPosterUrl,
                existing.mobileVideoUrl,
            ]);
            try {
                await AuditLog.create({
                    tableName: 'heroslides',
                    recordId: id,
                    action: 'DELETE',
                    oldData: { title: existing.title, imageUrl: existing.imageUrl, videoUrl: existing.videoUrl || null },
                    newData: null,
                    performedBy: admin.email || admin.id,
                });
            } catch { /* non-fatal audit log */ }
        }
        await notifyStorefront(['hero']);
        return { error: null };
    }
    catch (err) { return { error: err instanceof Error ? err.message : 'Failed' }; }
}

// ============================================================================
// PROMO BANNERS (2x2 Grid)
// ============================================================================

export interface AdminPromoBanner {
    id: string;
    position: number;
    title: string;
    image_url: string | null;
    mobile_image_url: string | null;
    video_url: string | null;
    video_poster_url: string | null;
    link_url: string | null;
    alt_text: string;
    is_active: boolean;
    created_at: string;
    updated_at: string;
}

export interface PromoBannerFormData {
    position?: number;
    title: string;
    image_url?: string | null;
    mobile_image_url?: string | null;
    video_url?: string | null;
    video_poster_url?: string | null;
    link_url?: string | null;
    alt_text?: string;
    is_active?: boolean;
}

// Internal helpers imported from @/lib/promoBannerUtils

async function cleanupOrphanPromoMedia(urlsToClean: (string | null | undefined)[], excludeBannerId?: string) {
    for (const url of urlsToClean) {
        if (!url || !url.startsWith('/uploads/')) continue;
        const filter: Record<string, unknown> = {
            $or: [
                { imageUrl: url },
                { mobileImageUrl: url },
                { videoUrl: url },
                { videoPosterUrl: url },
            ],
        };
        if (excludeBannerId) {
            filter._id = { $ne: excludeBannerId };
        }
        const stillUsed = await PromoBanner.exists(filter);
        if (!stillUsed) {
            await deleteUploadedFile(url);
        }
    }
}

export async function getAdminPromoBanners(): Promise<AdminPromoBanner[]> {
    await connectToDatabase();
    await assertAdmin('admin:promo_banners');
    let banners = await PromoBanner.find().sort({ position: 1 }).lean();

    // Auto-seed if empty
    if (!banners || banners.length === 0) {
        const defaultSeeds = [
            {
                position: 1,
                title: 'Your Glow Essentials',
                imageUrl: '/ads/ad-skincare.jpg',
                mobileImageUrl: null,
                videoUrl: null,
                videoPosterUrl: null,
                linkUrl: '/shop?category=skincare',
                altText: 'Your Glow Essentials – Premium Skincare Collection',
                isActive: true,
                updatedBy: 'system:seed',
            },
            {
                position: 2,
                title: 'Makeup Meets Skincare',
                imageUrl: '/ads/ad-makeup.jpg',
                mobileImageUrl: null,
                videoUrl: null,
                videoPosterUrl: null,
                linkUrl: '/shop?category=makeup',
                altText: 'Makeup Meets Skincare – Radiant Beauty',
                isActive: true,
                updatedBy: 'system:seed',
            },
            {
                position: 3,
                title: 'Gentle Care Happy Baby',
                imageUrl: '/ads/ad-babycare.jpg',
                mobileImageUrl: null,
                videoUrl: null,
                videoPosterUrl: null,
                linkUrl: '/shop?category=baby-care',
                altText: 'Gentle Care Happy Baby – Organic & Nurturing',
                isActive: true,
                updatedBy: 'system:seed',
            },
            {
                position: 4,
                title: 'Healthy Hair Starts Here',
                imageUrl: '/ads/ad-haircare.svg',
                mobileImageUrl: null,
                videoUrl: null,
                videoPosterUrl: null,
                linkUrl: '/shop?category=hair-care',
                altText: 'Healthy Hair Starts Here – Hair Care Collection',
                isActive: true,
                updatedBy: 'system:seed',
            },
        ];
        for (const s of defaultSeeds) {
            await PromoBanner.findOneAndUpdate({ position: s.position }, { $setOnInsert: s }, { upsert: true });
        }
        banners = await PromoBanner.find().sort({ position: 1 }).lean();
    }

    return banners.map((b) => ({
        id: String(b._id),
        position: b.position,
        title: b.title,
        image_url: b.imageUrl,
        mobile_image_url: b.mobileImageUrl,
        video_url: b.videoUrl,
        video_poster_url: b.videoPosterUrl,
        link_url: b.linkUrl,
        alt_text: b.altText,
        is_active: b.isActive,
        created_at: b.createdAt.toISOString(),
        updated_at: b.updatedAt.toISOString(),
    }));
}

function buildPromoBannerTargetQuery(idOrPosition: string | number): Record<string, unknown> | null {
    const num = Number(idOrPosition);
    if (
        (typeof idOrPosition === 'number' || /^\d+$/.test(String(idOrPosition))) &&
        Number.isInteger(num) &&
        num >= 1 &&
        num <= 4
    ) {
        return { position: num };
    }
    const strId = String(idOrPosition);
    return isValidMongoId(strId) ? { _id: strId } : null;
}

export async function getAdminPromoBannerById(idOrPosition: string | number): Promise<AdminPromoBanner | null> {
    await connectToDatabase();
    await assertAdmin('admin:promo_banners');
    const query = buildPromoBannerTargetQuery(idOrPosition);
    if (!query) return null;

    const b = await PromoBanner.findOne(query).lean();
    if (!b) return null;

    return {
        id: String(b._id),
        position: b.position,
        title: b.title,
        image_url: b.imageUrl,
        mobile_image_url: b.mobileImageUrl,
        video_url: b.videoUrl,
        video_poster_url: b.videoPosterUrl,
        link_url: b.linkUrl,
        alt_text: b.altText,
        is_active: b.isActive,
        created_at: b.createdAt.toISOString(),
        updated_at: b.updatedAt.toISOString(),
    };
}

export async function updatePromoBanner(
    idOrPosition: string | number,
    data: PromoBannerFormData
): Promise<{ error: string | null; status?: number }> {
    await connectToDatabase();
    try {
        const admin = await assertAdmin('admin:promo_banners');
        const cleanData = sanitizeNoSql(data);
        if (!cleanData.title?.trim()) {
            return { error: 'Title is required', status: 422 };
        }

        if (cleanData.link_url && !isValidBannerLink(cleanData.link_url)) {
            return { error: 'Link URL must be a relative path or an https URL (no javascript: or data: links).', status: 422 };
        }

        const mediaCheck = validatePromoBannerMedia({
            image_url: cleanData.image_url,
            mobile_image_url: cleanData.mobile_image_url,
            video_url: cleanData.video_url,
            video_poster_url: cleanData.video_poster_url,
        });
        if (!mediaCheck.valid) {
            return { error: mediaCheck.error, status: 422 };
        }

        const query = buildPromoBannerTargetQuery(idOrPosition);
        if (!query) {
            return { error: 'Invalid promo banner target', status: 400 };
        }

        const existing = await PromoBanner.findOne(query).lean();
        if (!existing) {
            return { error: 'Promo banner not found', status: 404 };
        }

        const nextImage = mediaCheck.normalized.image_url;
        const nextMobileImage = mediaCheck.normalized.mobile_image_url;
        const nextVideo = mediaCheck.normalized.video_url;
        const nextPoster = mediaCheck.normalized.video_poster_url;
        const nextLink = cleanData.link_url ? cleanData.link_url.trim() : null;
        const nextAlt = cleanData.alt_text !== undefined ? cleanData.alt_text.trim() : (existing.altText || cleanData.title.trim());
        const nextIsActive = cleanData.is_active !== undefined ? Boolean(cleanData.is_active) : existing.isActive;

        await PromoBanner.findByIdAndUpdate(existing._id, {
            title: cleanData.title.trim(),
            imageUrl: nextImage,
            mobileImageUrl: nextMobileImage,
            videoUrl: nextVideo,
            videoPosterUrl: nextPoster,
            linkUrl: nextLink,
            altText: nextAlt,
            isActive: nextIsActive,
            updatedBy: admin.email || admin.id,
        });

        // Clean up replaced or removed uploaded media ONLY after the DB save succeeds
        const replacedUrls: (string | null | undefined)[] = [];
        if (existing.imageUrl && existing.imageUrl !== nextImage) replacedUrls.push(existing.imageUrl);
        if (existing.mobileImageUrl && existing.mobileImageUrl !== nextMobileImage) replacedUrls.push(existing.mobileImageUrl);
        if (existing.videoUrl && existing.videoUrl !== nextVideo) replacedUrls.push(existing.videoUrl);
        if (existing.videoPosterUrl && existing.videoPosterUrl !== nextPoster) replacedUrls.push(existing.videoPosterUrl);

        if (replacedUrls.length > 0) {
            await cleanupOrphanPromoMedia(replacedUrls, String(existing._id));
        }

        try {
            await AuditLog.create({
                tableName: 'promo_banners',
                recordId: String(existing._id),
                action: 'UPDATE',
                oldData: {
                    position: existing.position,
                    title: existing.title,
                    imageUrl: existing.imageUrl,
                    videoUrl: existing.videoUrl,
                    linkUrl: existing.linkUrl,
                    isActive: existing.isActive,
                },
                newData: {
                    position: existing.position,
                    title: cleanData.title.trim(),
                    imageUrl: nextImage,
                    videoUrl: nextVideo,
                    linkUrl: nextLink,
                    isActive: nextIsActive,
                },
                performedBy: admin.email || admin.id,
            });
        } catch { /* non-fatal audit log */ }

        await notifyStorefront(['promo-banners']);
        return { error: null, status: 200 };
    } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed';
        const status = msg.startsWith('401') ? 401 : msg.startsWith('403') ? 403 : 500;
        return { error: msg, status };
    }
}

export async function clearPromoBannerMedia(
    idOrPosition: string | number,
    mediaField: 'image' | 'mobile_image' | 'video' | 'video_poster'
): Promise<{ error: string | null; status?: number }> {
    await connectToDatabase();
    try {
        const admin = await assertAdmin('admin:promo_banners');
        const query = buildPromoBannerTargetQuery(idOrPosition);
        if (!query) return { error: 'Invalid promo banner target', status: 400 };

        const existing = await PromoBanner.findOne(query).lean();
        if (!existing) return { error: 'Promo banner not found', status: 404 };

        const updateObj: Record<string, null> = {};
        let urlToCleanup: string | null = null;

        if (mediaField === 'image') {
            if (!existing.mobileImageUrl && !existing.videoUrl) {
                return { error: 'Cannot remove image: at least one image or video is required.', status: 422 };
            }
            updateObj.imageUrl = null;
            urlToCleanup = existing.imageUrl;
        } else if (mediaField === 'mobile_image') {
            if (!existing.imageUrl && !existing.videoUrl) {
                return { error: 'Cannot remove mobile image: at least one image or video is required.', status: 422 };
            }
            updateObj.mobileImageUrl = null;
            urlToCleanup = existing.mobileImageUrl;
        } else if (mediaField === 'video') {
            if (!existing.imageUrl && !existing.mobileImageUrl) {
                return { error: 'Cannot remove video: at least one image or video is required.', status: 422 };
            }
            updateObj.videoUrl = null;
            urlToCleanup = existing.videoUrl;
        } else if (mediaField === 'video_poster') {
            updateObj.videoPosterUrl = null;
            urlToCleanup = existing.videoPosterUrl;
        } else {
            return { error: 'Invalid media field specified.', status: 422 };
        }

        await PromoBanner.findByIdAndUpdate(existing._id, updateObj);

        if (urlToCleanup) {
            await cleanupOrphanPromoMedia([urlToCleanup], String(existing._id));
        }

        try {
            await AuditLog.create({
                tableName: 'promo_banners',
                recordId: String(existing._id),
                action: 'UPDATE',
                oldData: { [mediaField]: urlToCleanup },
                newData: { [mediaField]: null },
                performedBy: admin.email || admin.id,
            });
        } catch { /* non-fatal audit log */ }

        await notifyStorefront(['promo-banners']);
        return { error: null, status: 200 };
    } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed';
        const status = msg.startsWith('401') ? 401 : msg.startsWith('403') ? 403 : 500;
        return { error: msg, status };
    }
}

// ============================================================================
// ABOUT CONTENT
// ============================================================================

export async function getAboutContent(): Promise<AboutContentMap> {
    await connectToDatabase();
    await assertAdmin('admin:about');
    const data = await AboutContent.find().lean();
    const map: AboutContentMap = {};
    data.forEach(row => { map[row.sectionKey] = row.content; });
    return map;
}

export async function updateAboutSection(sectionKey: string, content: unknown): Promise<{ error: string | null }> {
    await connectToDatabase();
    try {
        await assertAdmin('admin:about');
        const cleanKey = sanitizeNoSql(sectionKey);
        const cleanContent = sanitizeNoSql(content);
        await AboutContent.findOneAndUpdate(
            { sectionKey: cleanKey },
            { sectionKey: cleanKey, content: cleanContent, updatedAt: new Date() },
            { upsert: true }
        );
        revalidatePath('/about');
        revalidatePath('/about-us');
        revalidatePath('/admin/about');
        await notifyStorefront(['about']);
        return { error: null };
    } catch (err) {
        return { error: err instanceof Error ? err.message : 'Failed' };
    }
}

// ============================================================================
// NAV LINKS CRUD
// ============================================================================

export async function getAdminNavLinks(): Promise<AdminNavLink[]> {
    await connectToDatabase();
    await assertAdmin('admin:navigation');
    const all = await NavLink.find().populate('linkedCategoryId', 'name').sort({ sortOrder: 1 }).lean();

    const mapped: AdminNavLink[] = all.map(n => {
        const linkedCat = n.linkedCategoryId as unknown as Record<string, unknown> | null;
        return {
            id: String(n._id), parent_id: n.parentId ? String(n.parentId) : null,
            label: n.label, href: n.href, highlight: n.highlight, is_active: n.isActive,
            sort_order: n.sortOrder,
            linked_category_id: n.linkedCategoryId ? String((linkedCat as Record<string, unknown>)?._id || n.linkedCategoryId) : null,
            linked_category_name: linkedCat ? (linkedCat.name as string) : null,
            created_at: n.createdAt.toISOString(), updated_at: n.updatedAt.toISOString(),
        };
    });

    const topLevel = mapped.filter(n => !n.parent_id);
    const children = mapped.filter(n => n.parent_id);
    for (const parent of topLevel) {
        parent.children = children.filter(c => c.parent_id === parent.id).sort((a, b) => a.sort_order - b.sort_order);
    }
    return topLevel;
}

export async function createNavLink(data: NavLinkFormData): Promise<{ id: string | null; error: string | null }> {
    await connectToDatabase();
    try {
        await assertAdmin('admin:navigation');
        const cleanData = sanitizeNoSql(data);
        if (!cleanData.label?.trim()) return { id: null, error: 'Label is required' };
        if (!isSafeNavHref(cleanData.href)) {
            return { id: null, error: 'Invalid link URL (javascript:, data:, vbscript: are disallowed)' };
        }
        const link = await NavLink.create({
            parentId: cleanData.parent_id || null, label: cleanData.label.trim(), href: cleanData.href.trim(),
            highlight: cleanData.highlight, isActive: cleanData.is_active, sortOrder: cleanData.sort_order,
            linkedCategoryId: cleanData.linked_category_id || null,
        });
        await notifyStorefront(['navigation', 'categories']);
        return { id: String(link._id), error: null };
    } catch (err) {
        return { id: null, error: err instanceof Error ? err.message : 'Failed' };
    }
}

export async function updateNavLink(id: string, data: NavLinkFormData): Promise<{ error: string | null }> {
    await connectToDatabase();
    try {
        await assertAdmin('admin:navigation');
        if (!isValidMongoId(id)) return { error: 'Invalid navigation link ID' };
        const cleanData = sanitizeNoSql(data);
        if (!cleanData.label?.trim()) return { error: 'Label is required' };
        if (cleanData.parent_id === id) return { error: 'A navigation link cannot be its own parent' };
        if (cleanData.parent_id) {
            if (!isValidMongoId(cleanData.parent_id)) {
                return { error: 'Invalid parent navigation link ID' };
            }
            const [hasChildren, parentLink] = await Promise.all([
                NavLink.exists({ parentId: id }),
                NavLink.findById(cleanData.parent_id).select('parentId').lean(),
            ]);
            if (hasChildren) {
                return { error: 'Cannot nest a link that already has child items' };
            }
            if (!parentLink || parentLink.parentId) {
                return { error: 'Parent must be an existing top-level navigation link' };
            }
        }
        if (!isSafeNavHref(cleanData.href)) {
            return { error: 'Invalid link URL (javascript:, data:, vbscript: are disallowed)' };
        }
        await NavLink.findByIdAndUpdate(id, {
            parentId: cleanData.parent_id || null, label: cleanData.label.trim(), href: cleanData.href.trim(),
            highlight: cleanData.highlight, isActive: cleanData.is_active, sortOrder: cleanData.sort_order,
            linkedCategoryId: cleanData.linked_category_id || null,
        });
        await notifyStorefront(['navigation', 'categories']);
        return { error: null };
    } catch (err) {
        return { error: err instanceof Error ? err.message : 'Failed' };
    }
}

export async function deleteNavLink(id: string): Promise<{ error: string | null }> {
    await connectToDatabase();
    try {
        await assertAdmin('admin:navigation');
        if (!isValidMongoId(id)) return { error: 'Invalid navigation link ID' };
        await NavLink.deleteMany({ parentId: id });
        await NavLink.findByIdAndDelete(id);
        await notifyStorefront(['navigation', 'categories']);
        return { error: null };
    }
    catch (err) { return { error: err instanceof Error ? err.message : 'Failed' }; }
}

// ============================================================================
// SITE SETTINGS (ADMIN)
// ============================================================================

export async function getAdminSiteSettings(): Promise<SiteSettingRow[]> {
    await connectToDatabase();
    await assertAdmin('admin:settings');
    
    const DEFAULT_POLICIES = [
        {
            key: 'policy_terms',
            value: { content: 'Welcome to ValleyCentia. Please read these Terms of Service carefully before using our website or registering for an account.\n\n1. Account Creation & Verification\nWhen creating an account, you must provide accurate, complete, and current information.\n\n2. Intellectual Property\nThe website and its original content, features, and functionality are and will remain the exclusive property of ValleyCentia.' },
            description: 'Terms and Conditions Policy content'
        },
        {
            key: 'policy_privacy',
            value: { content: 'ValleyCentia values your privacy. This Privacy Policy details how we collect, use, and safeguard your personal information.\n\n1. Information We Collect\nWe collect name, email, shipping/billing address, and payment info.\n\n2. Sharing & Disclosures\nWe do not sell your personal data. We only share details with trusted third-party providers involved in fulfillment and delivery.' },
            description: 'Privacy Policy content'
        },
        {
            key: 'policy_returns',
            value: { content: 'Return & Refund Policy:\n\n1. Returns\nYou can return any product within 30 days of delivery if it is unused and in its original packaging.\n\n2. Refunds\nOnce we receive and inspect your item, we will process your refund within 7-10 business days.' },
            description: 'Return and Refund Policy content'
        },
        {
            key: 'policy_delivery',
            value: { content: 'Delivery Policy:\n\n1. Shipping Rates\nWe offer free shipping on orders over ৳499. For other orders, standard shipping fees apply based on region.\n\n2. Delivery Times\nOrders inside Dhaka are delivered in 2-3 business days. Orders outside Dhaka take 3-5 business days.' },
            description: 'Delivery Policy content'
        },
        {
            key: 'footer_about_text',
            value: { text: 'Curating premium fashion and accessories for the modern lifestyle. Quality craftsmanship meets contemporary design.' },
            description: 'Footer about text / description'
        },
        {
            key: 'footer_contact_info',
            value: { email: 'hello@valleycentia.com', phone: '+1 (234) 567-890', address: 'New York, NY 10001' },
            description: 'Footer contact info (email, phone, address)'
        },
        {
            key: 'footer_social_links',
            value: { facebook: '#', instagram: '#', twitter: '#', youtube: '#' },
            description: 'Footer social media links'
        },
        {
            key: 'header_settings',
            value: { show_announcement: false, announcement_text: '' },
            description: 'Header announcement banner toggle and text',
        },
        {
            key: 'maintenance_mode',
            value: { enabled: false, message: 'We are currently performing scheduled maintenance. Please check back shortly!' },
            description: 'Storefront maintenance mode gate and message',
        },
        {
            key: 'free_shipping_threshold',
            value: { amount: 999, currency: 'BDT' },
            description: 'Minimum order value for free shipping',
        },
        {
            key: 'shipping_fee',
            value: { dhaka: 80, outside_dhaka: 150, currency: 'BDT' },
            description: 'Standard shipping fees by delivery region',
        },
        {
            key: 'max_cart_quantity',
            value: { value: 10 },
            description: 'Maximum quantity per product in cart',
        },
        {
            key: 'contact_email',
            value: { value: 'support@valleycentia.com' },
            description: 'Customer support email',
        },
        {
            key: 'careers_email',
            value: { value: 'careers@valleycentia.com' },
            description: 'Careers application email',
        },
        {
            key: 'footer_links',
            value: {
                links_json: JSON.stringify({
                    shop: [
                        { name: 'New Arrivals', href: '/shop?sort=newest' },
                        { name: 'Best Sellers', href: '/shop?sort=popular' },
                        { name: 'Sale', href: '/shop?deal=true' },
                        { name: 'All Products', href: '/shop' }
                    ],
                    company: [
                        { name: 'About Us', href: '/about' },
                        { name: 'Careers', href: '/careers' },
                        { name: 'Press', href: '/press' },
                        { name: 'Blog', href: '/blog' }
                    ],
                    support: [
                        { name: 'Help Center', href: '/help' },
                        { name: 'Contact Us', href: '/about' }
                    ],
                    legal: [
                        { name: 'Privacy Policy', href: '/privacy' },
                        { name: 'Terms & Conditions', href: '/terms' },
                        { name: 'Cookie Policy', href: '/cookies' },
                        { name: 'Delivery Policy', href: '/shipping' },
                        { name: 'Return & Refund Policy', href: '/returns' }
                    ]
                }, null, 4)
            },
            description: 'Footer columns links configuration (JSON)'
        }
    ];

    for (const p of DEFAULT_POLICIES) {
        const exists = await SiteSetting.findOne({ key: p.key });
        if (!exists) {
            await SiteSetting.create({
                key: p.key,
                value: p.value,
                description: p.description,
                updatedAt: new Date()
            });
        }
    }

    const settings = await SiteSetting.find().sort({ key: 1 }).lean();
    return settings.map(s => {
        const safeValue =
            s.value && typeof s.value === 'object' && !Array.isArray(s.value)
                ? (s.value as Record<string, unknown>)
                : { value: s.value ?? '' };
        const docWithOptionalTs = s as { updatedAt?: unknown; createdAt?: unknown };
        return {
            key: s.key,
            value: safeValue,
            description: s.description ?? null,
            updated_at: toSafeIsoString(docWithOptionalTs.updatedAt ?? docWithOptionalTs.createdAt),
        };
    });
}

export async function getAdminNavigationEnabled(): Promise<boolean> {
    await connectToDatabase();
    await assertAdmin(['admin:navigation', 'admin:settings']);
    const setting = await SiteSetting.findOne({ key: 'navigation_settings' }).lean();
    if (setting && typeof setting.value === 'object' && setting.value !== null) {
        const val = setting.value as Record<string, unknown>;
        if (typeof val.enabled === 'boolean') {
            return val.enabled;
        }
    }
    return true;
}

export async function setAdminNavigationEnabled(enabled: boolean): Promise<{ error: string | null }> {
    await connectToDatabase();
    try {
        await assertAdmin(['admin:navigation', 'admin:settings']);
        await SiteSetting.findOneAndUpdate(
            { key: 'navigation_settings' },
            {
                key: 'navigation_settings',
                value: { enabled },
                description: 'Master toggle for category navigation in header and mobile menu',
                updatedAt: new Date(),
            },
            { upsert: true }
        );
        await notifyStorefront(['site-settings', 'navigation', 'categories']);
        return { error: null };
    } catch (err) {
        return { error: err instanceof Error ? err.message : 'Failed' };
    }
}

export async function updateSiteSetting(key: string, value: Record<string, unknown>): Promise<{ error: string | null }> {
    await connectToDatabase();
    try {
        await assertAdmin('admin:settings');
        const cleanKey = sanitizeNoSql(key);
        const cleanValue = sanitizeNoSql(value);
        await SiteSetting.findOneAndUpdate(
            { key: cleanKey },
            { $set: { key: cleanKey, value: cleanValue, updatedAt: new Date() } },
            { upsert: true }
        );
        if (cleanKey === 'navigation_settings') {
            await notifyStorefront(['site-settings', 'navigation', 'categories']);
        } else {
            await notifyStorefront(['site-settings']);
        }
        return { error: null };
    } catch (err) {
        return { error: err instanceof Error ? err.message : 'Failed' };
    }
}

// ============================================================================
// COUPONS CRUD (ADMIN)
// ============================================================================

export async function getAdminCoupons(): Promise<AdminCoupon[]> {
    await connectToDatabase();
    await assertAdmin('admin:coupons');
    const coupons = await Coupon.find().sort({ createdAt: -1 }).lean();
    return coupons.map(c => ({
        id: String(c._id), code: c.code, description: c.description,
        discount_type: c.discountType as 'percentage' | 'fixed_amount' | 'free_shipping',
        discount_value: c.discountValue, minimum_order_value: c.minimumOrderValue,
        max_discount_amount: c.maxDiscountAmount, usage_limit: c.usageLimit,
        usage_count: c.usageCount, per_user_limit: c.perUserLimit, is_active: c.isActive,
        starts_at: c.startsAt.toISOString(), expires_at: c.expiresAt?.toISOString() || null,
        created_at: c.createdAt.toISOString(), updated_at: c.updatedAt.toISOString(),
    }));
}

function validateCouponData(cleanData: CouponFormData): string | null {
    const code = (cleanData.code || '').trim();
    if (!code) return 'Coupon code is required';
    const discountVal = Number(cleanData.discount_value || 0);
    if (cleanData.discount_type !== 'free_shipping') {
        if (!Number.isFinite(discountVal) || discountVal <= 0) {
            return 'Discount value must be greater than 0';
        }
        if (cleanData.discount_type === 'percentage' && discountVal > 100) {
            return 'Percentage discount cannot exceed 100%';
        }
    }
    const minOrder = Number(cleanData.minimum_order_value || 0);
    if (!Number.isFinite(minOrder) || minOrder < 0) {
        return 'Minimum order value cannot be negative';
    }
    const perUser = Number(cleanData.per_user_limit || 1);
    if (!Number.isFinite(perUser) || perUser < 1) {
        return 'Per user limit must be at least 1';
    }
    if (cleanData.expires_at) {
        const expDate = new Date(cleanData.expires_at);
        if (isNaN(expDate.getTime())) {
            return 'Invalid expiry date';
        }
    }
    return null;
}

export async function createCoupon(data: CouponFormData): Promise<{ id: string | null; error: string | null }> {
    await connectToDatabase();
    try {
        await assertAdmin('admin:coupons');
        const cleanData = sanitizeNoSql(data);
        const validationError = validateCouponData(cleanData);
        if (validationError) return { id: null, error: validationError };
        const coupon = await Coupon.create({
            code: cleanData.code.toUpperCase().trim(), description: cleanData.description || null,
            discountType: cleanData.discount_type,
            discountValue: cleanData.discount_type === 'free_shipping' ? 0 : Number(cleanData.discount_value),
            minimumOrderValue: Number(cleanData.minimum_order_value) || 0, maxDiscountAmount: cleanData.max_discount_amount || null,
            usageLimit: cleanData.usage_limit || null, perUserLimit: Math.max(1, Number(cleanData.per_user_limit) || 1),
            isActive: cleanData.is_active, expiresAt: cleanData.expires_at ? new Date(cleanData.expires_at) : null,
        });
        await notifyStorefront(['coupons']);
        return { id: String(coupon._id), error: null };
    } catch (err) {
        return { id: null, error: err instanceof Error ? err.message : 'Failed' };
    }
}

export async function updateCoupon(id: string, data: CouponFormData): Promise<{ error: string | null }> {
    await connectToDatabase();
    try {
        await assertAdmin('admin:coupons');
        if (!isValidMongoId(id)) return { error: 'Invalid coupon ID' };
        const cleanData = sanitizeNoSql(data);
        const validationError = validateCouponData(cleanData);
        if (validationError) return { error: validationError };
        await Coupon.findByIdAndUpdate(id, {
            code: cleanData.code.toUpperCase().trim(), description: cleanData.description || null,
            discountType: cleanData.discount_type,
            discountValue: cleanData.discount_type === 'free_shipping' ? 0 : Number(cleanData.discount_value),
            minimumOrderValue: Number(cleanData.minimum_order_value) || 0, maxDiscountAmount: cleanData.max_discount_amount || null,
            usageLimit: cleanData.usage_limit || null, perUserLimit: Math.max(1, Number(cleanData.per_user_limit) || 1),
            isActive: cleanData.is_active, expiresAt: cleanData.expires_at ? new Date(cleanData.expires_at) : null,
        });
        await notifyStorefront(['coupons']);
        return { error: null };
    } catch (err) {
        return { error: err instanceof Error ? err.message : 'Failed' };
    }
}

export async function deleteCoupon(id: string): Promise<{ error: string | null }> {
    await connectToDatabase();
    try {
        await assertAdmin('admin:coupons');
        if (!isValidMongoId(id)) return { error: 'Invalid coupon ID' };
        await Coupon.findByIdAndDelete(id);
        await ProductCoupon.deleteMany({ couponId: id });
        await notifyStorefront(['coupons', 'products']);
        return { error: null };
    }
    catch (err) { return { error: err instanceof Error ? err.message : 'Failed' }; }
}

// ============================================================================
// VISIBLE CHANGES CRUD
// ============================================================================

export async function getAdminVisibleChanges(): Promise<AdminVisibleChange[]> {
    await connectToDatabase();
    await assertAdmin('admin:visible_changes');
    const changes = await VisibleChange.find()
        .populate('productId', 'name slug basePrice compareAtPrice discountPercent ratingAvg reviewCount images sizes')
        .sort({ sortOrder: 1, createdAt: -1 }).lean();

    return changes.map(vc => {
        const product = vc.productId as unknown as Record<string, unknown> | null;
        const images = product ? (product.images as Array<Record<string, unknown>>) || [] : [];
        const primaryImage = images.find(i => i.isPrimary) || images[0];
        const sizes = product ? (product.sizes as Array<Record<string, unknown>>) || [] : [];
        const activeSizes = sizes.filter(s => s && s.isActive !== false);
        const defaultSize = activeSizes.find(s => s.isDefault) || activeSizes[0];

        const basePrice = defaultSize ? (defaultSize.price as number) : (product ? (product.basePrice as number) : null);
        const discountPercent = product ? ((product.discountPercent as number) || 0) : null;

        let compareAtPrice: number | null = null;
        if (defaultSize) {
            const sizePrice = defaultSize.price as number;
            compareAtPrice = (discountPercent !== null && discountPercent > 0 && discountPercent < 100)
                ? Math.ceil(sizePrice / (1 - discountPercent / 100))
                : sizePrice;
        } else if (product) {
            compareAtPrice = (product.compareAtPrice as number) || null;
        }

        return {
            id: String(vc._id), product_id: vc.productId ? String((product as Record<string, unknown>)?._id || vc.productId) : null,
            before_image: vc.beforeImage, after_image: vc.afterImage,
            before_label: vc.beforeLabel, after_label: vc.afterLabel,
            is_active: vc.isActive, sort_order: vc.sortOrder,
            created_at: vc.createdAt.toISOString(), updated_at: vc.updatedAt.toISOString(),
            product_name: product ? (product.name as string) : null,
            product_slug: product ? (product.slug as string) : null,
            product_image: primaryImage ? (primaryImage.url as string) : null,
            product_price: basePrice,
            product_original_price: compareAtPrice,
            product_discount_percent: discountPercent,
            product_rating: product ? (product.ratingAvg as number) : null,
            product_review_count: product ? (product.reviewCount as number) : null,
        };
    });
}

export async function createVisibleChange(data: VisibleChangeFormData): Promise<{ id: string | null; error: string | null }> {
    await connectToDatabase();
    try {
        await assertAdmin('admin:visible_changes');
        const cleanData = sanitizeNoSql(data);
        const vc = await VisibleChange.create({
            productId: cleanData.product_id || null, beforeImage: cleanData.before_image,
            afterImage: cleanData.after_image, beforeLabel: cleanData.before_label || 'Day 1',
            afterLabel: cleanData.after_label || 'Day 30', isActive: cleanData.is_active, sortOrder: cleanData.sort_order,
        });
        await notifyStorefront(['visible-changes']);
        return { id: String(vc._id), error: null };
    } catch (err) {
        return { id: null, error: err instanceof Error ? err.message : 'Failed' };
    }
}

async function cleanupOrphanVisibleChangeMedia(urls: (string | null | undefined)[], excludeId?: string) {
    for (const url of urls) {
        if (!url || !url.startsWith('/uploads/')) continue;
        const query: Record<string, unknown> = {
            $or: [{ beforeImage: url }, { afterImage: url }],
        };
        if (excludeId && isValidMongoId(excludeId)) {
            query._id = { $ne: excludeId };
        }
        const stillUsed = await VisibleChange.exists(query);
        if (!stillUsed) {
            await deleteUploadedFile(url);
        }
    }
}

export async function updateVisibleChange(id: string, data: VisibleChangeFormData): Promise<{ error: string | null }> {
    await connectToDatabase();
    try {
        await assertAdmin('admin:visible_changes');
        if (!isValidMongoId(id)) return { error: 'Invalid visible change ID' };
        const cleanData = sanitizeNoSql(data);
        const existing = await VisibleChange.findById(id).select('beforeImage afterImage').lean();
        if (!existing) return { error: 'Visible change entry not found' };

        await VisibleChange.findByIdAndUpdate(id, {
            productId: cleanData.product_id || null, beforeImage: cleanData.before_image,
            afterImage: cleanData.after_image, beforeLabel: cleanData.before_label || 'Day 1',
            afterLabel: cleanData.after_label || 'Day 30', isActive: cleanData.is_active, sortOrder: cleanData.sort_order,
        });

        const replaced: string[] = [];
        if (existing.beforeImage && existing.beforeImage !== cleanData.before_image) replaced.push(existing.beforeImage);
        if (existing.afterImage && existing.afterImage !== cleanData.after_image) replaced.push(existing.afterImage);
        if (replaced.length > 0) {
            await cleanupOrphanVisibleChangeMedia(replaced, id);
        }

        await notifyStorefront(['visible-changes']);
        return { error: null };
    } catch (err) {
        return { error: err instanceof Error ? err.message : 'Failed' };
    }
}

export async function deleteVisibleChange(id: string): Promise<{ error: string | null }> {
    await connectToDatabase();
    try {
        await assertAdmin('admin:visible_changes');
        if (!isValidMongoId(id)) return { error: 'Invalid visible change ID' };
        const existing = await VisibleChange.findById(id).select('beforeImage afterImage').lean();
        await VisibleChange.findByIdAndDelete(id);
        if (existing) {
            await cleanupOrphanVisibleChangeMedia([existing.beforeImage, existing.afterImage]);
        }
        await notifyStorefront(['visible-changes']);
        return { error: null };
    }
    catch (err) { return { error: err instanceof Error ? err.message : 'Failed' }; }
}

export async function getActiveProductsSimple(): Promise<{ id: string; name: string; slug: string }[]> {
    await connectToDatabase();
    await assertAdmin(['admin:products_view', 'admin:products_manage', 'admin:coupons', 'admin:visible_changes']);
    const list = await Product.find({ isActive: true }).select('name slug').sort('name').lean();
    return list.map(p => ({ id: String(p._id), name: p.name, slug: p.slug }));
}

export async function getAvailableCouponsSimple(): Promise<{ id: string; code: string }[]> {
    await connectToDatabase();
    await assertAdmin(['admin:coupons', 'admin:products_manage']);
    const list = await Coupon.find({ isActive: true }).sort('code').lean();
    return list.map(c => ({ id: String(c._id), code: c.code }));
}

export async function getProductCoupon(productId: string): Promise<{ couponId: string; couponPrice: number | null } | null> {
    await connectToDatabase();
    await assertAdmin(['admin:coupons', 'admin:products_view', 'admin:products_manage']);
    if (!isValidMongoId(productId)) return null;
    const pc = await ProductCoupon.findOne({ productId }).lean();
    if (!pc) return null;
    return { couponId: String(pc.couponId), couponPrice: pc.couponPrice };
}

export async function assignProductCoupon(productId: string, couponId: string | null, couponPrice: number | null): Promise<void> {
    await connectToDatabase();
    await assertAdmin(['admin:coupons', 'admin:products_manage']);
    if (!isValidMongoId(productId)) {
        throw new Error('Invalid product ID');
    }
    if (couponId && !isValidMongoId(couponId)) {
        throw new Error('Invalid coupon ID');
    }
    // Delete existing assignment
    await ProductCoupon.deleteMany({ productId });
    // Insert new one if selected
    if (couponId) {
        await ProductCoupon.create({
            productId,
            couponId,
            couponPrice: couponPrice !== null && Number.isFinite(Number(couponPrice)) ? Math.max(0, Number(couponPrice)) : null,
        });
    }
    await notifyStorefront(['products', 'coupons']);
}

// ============================================================================
// USERS & GUESTS MANAGEMENT TYPES & ACTIONS
// ============================================================================

export interface AdminUserRow {
    id: string;
    avatar_url: string | null;
    full_name: string | null;
    display_name: string | null;
    email: string;
    phone: string | null;
    role: string;
    registered_date: string;
    last_login: string | null;
    status: 'active' | 'suspended';
    is_anonymized: boolean;
    total_orders: number;
    total_spend: number;
}

export interface AdminUsersFilter {
    page?: number;
    limit?: number;
    search?: string;
    role?: 'all' | 'customer' | 'admin';
    status?: 'all' | 'active' | 'suspended';
    dateFrom?: string;
    dateTo?: string;
    hasOrders?: 'all' | 'yes' | 'no';
    sortBy?: 'name' | 'registered' | 'last_login' | 'spend' | 'orders';
    sortOrder?: 'asc' | 'desc';
    sync?: boolean;
}

export interface AdminGuestRow {
    id: string;
    name: string | null;
    phone: string;
    email: string | null;
    first_seen: string;
    last_seen: string;
    status: 'active' | 'suspended';
    order_count: number;
    total_spend: number;
    is_merged: boolean;
}

export interface AdminGuestsFilter {
    page?: number;
    limit?: number;
    search?: string;
    status?: 'all' | 'active' | 'suspended';
    dateFrom?: string;
    dateTo?: string;
    hasOrders?: 'all' | 'yes' | 'no';
    sortBy?: 'name' | 'first_seen' | 'last_seen' | 'spend' | 'orders';
    sortOrder?: 'asc' | 'desc';
    sync?: boolean;
}

export interface UserProfileDetails {
    user: {
        id: string;
        avatar_url: string | null;
        full_name: string | null;
        display_name: string | null;
        email: string;
        phone: string | null;
        role: string;
        status: 'active' | 'suspended';
        is_email_verified: boolean;
        is_phone_verified: boolean;
        provider: string;
        registered_date: string;
        last_login: string | null;
        is_anonymized: boolean;
        total_orders: number;
        total_spend: number;
    };
    addresses: Array<{
        id: string;
        label: string;
        full_name: string;
        phone: string;
        address_line_1: string;
        address_line_2: string | null;
        city: string;
        state: string | null;
        postal_code: string | null;
        country: string;
        is_default: boolean;
    }>;
    orders: Array<{
        id: string;
        order_number: string;
        status: string;
        payment_status: string;
        payment_method: string | null;
        total: number;
        currency: string;
        created_at: string;
        item_count: number;
        items: Array<{
            name: string;
            quantity: number;
            price: number;
        }>;
    }>;
    reviews: Array<{
        id: string;
        product_id: string;
        rating: number;
        title: string | null;
        body: string | null;
        status: string;
        is_verified: boolean;
        is_approved: boolean;
        helpful_count: number;
        report_count: number;
        created_at: string;
    }>;
    reports: {
        filed: Array<{
            review_id: string;
            reason: string;
            details: string | null;
            created_at: string;
        }>;
        received: Array<{
            review_id: string;
            reporter_id: string;
            reason: string;
            details: string | null;
            created_at: string;
        }>;
    };
    status_history: Array<{
        status: string;
        note: string | null;
        changed_by: string | null;
        created_at: string;
    }>;
    rewards?: {
        points: number;
        tier: string;
        tier_key: string;
        transactions: Array<{
            id: string;
            points: number;
            type: string;
            description: string;
            created_at: string;
        }>;
    };
    audit_notes: Array<{
        id: string;
        action: string;
        performed_by: string | null;
        performed_at: string;
        details?: Record<string, unknown> | null;
    }>;
}

export interface GuestProfileDetails {
    guest: {
        id: string;
        name: string | null;
        phone: string;
        email: string | null;
        status: 'active' | 'suspended';
        first_seen: string;
        last_seen: string;
        order_count: number;
        total_spend: number;
        is_merged: boolean;
        merged_to_user_id: string | null;
        merged_at: string | null;
    };
    addresses: Array<{
        full_name: string;
        phone: string;
        address_line_1: string;
        address_line_2: string | null;
        city: string;
        state: string | null;
        postal_code: string | null;
        country: string;
        created_at: string;
    }>;
    orders: Array<{
        id: string;
        order_number: string;
        status: string;
        payment_status: string;
        payment_method: string | null;
        total: number;
        currency: string;
        created_at: string;
    }>;
    change_history: Array<{
        field: string;
        old_value: string | null;
        new_value: string | null;
        changed_at: string;
        reason: string | null;
    }>;
    order_metadata: Array<{
        order_id: string;
        ip: string | null;
        user_agent: string | null;
        created_at: string;
    }>;
}

export async function getAdminUsers(filters: AdminUsersFilter = {}): Promise<{
    users: AdminUserRow[];
    total: number;
    page: number;
    totalPages: number;
}> {
    await connectToDatabase();
    await assertAdminPermission('view_customers');
    await syncClerkUsersToMongo(Boolean(filters.sync));

    const page = Math.max(1, Number(filters.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(filters.limit) || 10));

    // Filter by role (default: show all registered users including customers & staff)
    const query: Record<string, unknown> = {};
    if (filters.role === 'customer') {
        query.role = { $nin: ['admin', 'superadmin'] };
    } else if (filters.role === 'admin') {
        query.role = { $in: ['admin', 'superadmin'] };
    }

    if (filters.status && filters.status !== 'all') {
        query.status = filters.status;
    }

    if (filters.dateFrom || filters.dateTo) {
        const createdRange: Record<string, Date> = {};
        if (filters.dateFrom) {
            const start = new Date(filters.dateFrom);
            if (!isNaN(start.getTime())) createdRange.$gte = start;
        }
        if (filters.dateTo) {
            const end = new Date(filters.dateTo);
            if (!isNaN(end.getTime())) {
                end.setHours(23, 59, 59, 999);
                createdRange.$lte = end;
            }
        }
        if (Object.keys(createdRange).length > 0) {
            query.createdAt = createdRange;
        }
    }

    if (filters.search && filters.search.trim()) {
        const s = filters.search.trim();
        const normalized = normalizePhoneNumber(s);
        const searchRegex = new RegExp(s.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&'), 'i');
        const orConditions: Array<Record<string, unknown>> = [
            { fullName: searchRegex },
            { displayName: searchRegex },
            { email: searchRegex },
            { clerkId: searchRegex },
        ];
        if (normalized) {
            orConditions.push({ phone: normalized });
        } else {
            orConditions.push({ phone: searchRegex });
        }
        query.$or = orConditions;
    }

    // 1. Fetch matching users
    const allMatchingUsers = await User.find(query).lean();

    // 2. Aggregate orders per user to get totalOrders & totalSpend
    const userIdentifiers: string[] = [];
    allMatchingUsers.forEach(u => {
        if (u._id) userIdentifiers.push(String(u._id));
        if (u.clerkId) userIdentifiers.push(u.clerkId);
    });

    const orderStats = await Order.aggregate([
        {
            $match: {
                userId: { $in: userIdentifiers },
                isDeleted: { $ne: true },
            },
        },
        {
            $group: {
                _id: "$userId",
                count: { $sum: 1 },
                spend: { $sum: "$total" },
            },
        },
    ]);

    const statsMap = new Map<string, { count: number; spend: number }>();
    orderStats.forEach(st => {
        if (st._id) statsMap.set(String(st._id), { count: st.count, spend: st.spend });
    });

    // 3. Map users with aggregated stats and masked phone
    let mappedUsers: AdminUserRow[] = allMatchingUsers.map(u => {
        const uId = String(u._id);
        const stat1 = statsMap.get(uId);
        const stat2 = u.clerkId && u.clerkId !== uId ? statsMap.get(u.clerkId) : undefined;
        const totalOrders = (stat1?.count || 0) + (stat2?.count || 0);
        const totalSpend = (stat1?.spend || 0) + (stat2?.spend || 0);

        return {
            id: uId,
            avatar_url: u.avatarUrl || null,
            full_name: u.fullName || u.displayName || 'Unnamed User',
            display_name: u.displayName || null,
            email: u.email || '—',
            phone: maskPhoneNumber(u.phone),
            role: String(u.role || 'customer').toLowerCase(),
            registered_date: toSafeIsoString(u.createdAt),
            last_login: u.lastLoginAt ? toSafeIsoString(u.lastLoginAt) : null,
            status: (u.status as 'active' | 'suspended') || 'active',
            is_anonymized: Boolean(u.isAnonymized),
            total_orders: totalOrders,
            total_spend: totalSpend,
        };
    });

    // 4. Filter by hasOrders
    if (filters.hasOrders === 'yes') {
        mappedUsers = mappedUsers.filter(u => u.total_orders > 0);
    } else if (filters.hasOrders === 'no') {
        mappedUsers = mappedUsers.filter(u => u.total_orders === 0);
    }

    // 5. Sort
    const sortBy = filters.sortBy || 'registered';
    const sortOrder = filters.sortOrder === 'asc' ? 1 : -1;

    mappedUsers.sort((a, b) => {
        if (sortBy === 'name') {
            return sortOrder * (a.full_name || '').localeCompare(b.full_name || '');
        }
        if (sortBy === 'spend') {
            return sortOrder * (a.total_spend - b.total_spend);
        }
        if (sortBy === 'orders') {
            return sortOrder * (a.total_orders - b.total_orders);
        }
        if (sortBy === 'last_login') {
            const timeA = a.last_login ? new Date(a.last_login).getTime() : 0;
            const timeB = b.last_login ? new Date(b.last_login).getTime() : 0;
            return sortOrder * (timeA - timeB);
        }
        // default: registered
        const timeA = new Date(a.registered_date).getTime();
        const timeB = new Date(b.registered_date).getTime();
        return sortOrder * (timeA - timeB);
    });

    const total = mappedUsers.length;
    const totalPages = Math.ceil(total / limit) || 1;
    const paginated = mappedUsers.slice((page - 1) * limit, page * limit);

    return {
        users: paginated,
        total,
        page,
        totalPages,
    };
}

export async function getAdminGuests(filters: AdminGuestsFilter = {}): Promise<{
    guests: AdminGuestRow[];
    total: number;
    page: number;
    totalPages: number;
}> {
    await connectToDatabase();
    await assertAdminPermission('view_customers');
    await syncMissingGuestsFromOrders(Boolean(filters.sync));

    const page = Math.max(1, Number(filters.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(filters.limit) || 10));

    const query: Record<string, unknown> = {};

    if (filters.status && filters.status !== 'all') {
        query.status = filters.status;
    }

    if (filters.dateFrom || filters.dateTo) {
        const firstSeenRange: Record<string, Date> = {};
        if (filters.dateFrom) {
            const start = new Date(filters.dateFrom);
            if (!isNaN(start.getTime())) firstSeenRange.$gte = start;
        }
        if (filters.dateTo) {
            const end = new Date(filters.dateTo);
            if (!isNaN(end.getTime())) {
                end.setHours(23, 59, 59, 999);
                firstSeenRange.$lte = end;
            }
        }
        if (Object.keys(firstSeenRange).length > 0) {
            query.firstSeen = firstSeenRange;
        }
    }

    if (filters.search && filters.search.trim()) {
        const s = filters.search.trim();
        const normalized = normalizePhoneNumber(s);
        const searchRegex = new RegExp(s.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&'), 'i');
        const orConditions: Array<Record<string, unknown>> = [
            { name: searchRegex },
            { email: searchRegex },
        ];
        if (normalized) {
            orConditions.push({ phone: normalized });
        } else {
            orConditions.push({ phone: searchRegex });
        }
        query.$or = orConditions;
    }

    if (filters.hasOrders === 'yes') {
        query.orderCount = { $gt: 0 };
    } else if (filters.hasOrders === 'no') {
        query.orderCount = { $eq: 0 };
    }

    const sortObj: Record<string, 1 | -1> = {};
    const dir = filters.sortOrder === 'asc' ? 1 : -1;
    if (filters.sortBy === 'name') sortObj.name = dir;
    else if (filters.sortBy === 'last_seen') sortObj.lastSeen = dir;
    else if (filters.sortBy === 'spend') sortObj.totalSpend = dir;
    else if (filters.sortBy === 'orders') sortObj.orderCount = dir;
    else sortObj.firstSeen = dir;

    const total = await Guest.countDocuments(query);
    const totalPages = Math.ceil(total / limit) || 1;

    const list = await Guest.find(query)
        .sort(sortObj)
        .skip((page - 1) * limit)
        .limit(limit)
        .lean();

    const guests: AdminGuestRow[] = list.map(g => ({
        id: String(g._id),
        name: g.name || 'Guest User',
        phone: maskPhoneNumber(g.phone),
        email: g.email || null,
        first_seen: toSafeIsoString(g.firstSeen),
        last_seen: toSafeIsoString(g.lastSeen),
        status: (g.status as 'active' | 'suspended') || 'active',
        order_count: g.orderCount || 0,
        total_spend: g.totalSpend || 0,
        is_merged: Boolean(g.isMerged),
    }));

    return {
        guests,
        total,
        page,
        totalPages,
    };
}

export async function getUserProfileDetails(userId: string): Promise<UserProfileDetails> {
    await connectToDatabase();
    const admin = await assertAdminPermission('view_customers');
    if (typeof userId !== 'string' || !userId.trim()) {
        throw new Error('Invalid user ID');
    }
    const cleanUserId = userId.trim();

    const userOrClauses: Record<string, unknown>[] = [{ clerkId: cleanUserId }];
    if (isValidMongoId(cleanUserId)) {
        userOrClauses.unshift({ _id: cleanUserId });
    }
    const user = await User.findOne({ $or: userOrClauses }).lean();

    if (!user) {
        throw new Error('User not found');
    }

    const userIds = Array.from(new Set([String(user._id), user.clerkId].filter(Boolean) as string[]));

    // Fetch addresses, orders, reviews, reports, statusHistory, auditLogs, rewards
    const [addresses, orders, reviews, filedReports, auditLogs, rewardTxList] = await Promise.all([
        Address.find({ userId: { $in: userIds } }).sort({ isDefault: -1, createdAt: -1 }).lean(),
        Order.find({ userId: { $in: userIds }, isDeleted: { $ne: true } }).sort({ createdAt: -1 }).lean(),
        Review.find({ userId: { $in: userIds }, isDeleted: { $ne: true } }).sort({ createdAt: -1 }).lean(),
        Review.find({ 'reports.userId': { $in: userIds } }).lean(),
        AuditLog.find({ recordId: String(user._id) }).sort({ performedAt: -1 }).limit(50).lean(),
        RewardTransaction.find({ userId: { $in: userIds } }).sort({ createdAt: -1 }).lean(),
    ]);

    // Calculate spend & order stats
    const totalSpend = orders.reduce((sum, o) => sum + (o.total || 0), 0);

    // Calculate reward points & tier
    let rewardPoints = 0;
    for (const tx of rewardTxList) {
        if (tx.type === 'earn' || tx.type === 'adjust') {
            rewardPoints += (tx.points || 0);
        } else if (tx.type === 'reverse' || tx.type === 'redeem') {
            rewardPoints -= Math.abs(tx.points || 0);
        }
    }
    rewardPoints = Math.max(0, rewardPoints);
    const userTier = getTierByPoints(rewardPoints);

    // Extract filed reports
    const filedList: Array<{ review_id: string; reason: string; details: string | null; created_at: string }> = [];
    filedReports.forEach(rev => {
        (rev.reports || []).forEach(r => {
            if (userIds.includes(r.userId)) {
                filedList.push({
                    review_id: String(rev._id),
                    reason: r.reason,
                    details: r.details || null,
                    created_at: r.createdAt ? r.createdAt.toISOString() : new Date().toISOString(),
                });
            }
        });
    });

    // Extract reports received on reviews written by user
    const receivedList: Array<{ review_id: string; reporter_id: string; reason: string; details: string | null; created_at: string }> = [];
    reviews.forEach(rev => {
        (rev.reports || []).forEach(r => {
            receivedList.push({
                review_id: String(rev._id),
                reporter_id: r.userId,
                reason: r.reason,
                details: r.details || null,
                created_at: r.createdAt ? r.createdAt.toISOString() : new Date().toISOString(),
            });
        });
    });

    // Log profile view in AuditLog
    await AuditLog.create({
        tableName: 'users',
        recordId: String(user._id),
        action: 'VIEW',
        performedBy: admin.id,
        metadata: {
            adminEmail: admin.email,
            note: 'Profile viewed in admin modal',
        },
        performedAt: new Date(),
    });

    return {
        user: {
            id: String(user._id),
            avatar_url: user.avatarUrl || null,
            full_name: user.fullName || user.displayName || 'Unnamed User',
            display_name: user.displayName || null,
            email: user.email || '',
            phone: user.phone || null, // Unmasked for modal view
            role: user.role || 'customer',
            status: (user.status as 'active' | 'suspended') || 'active',
            is_email_verified: Boolean(user.isEmailVerified),
            is_phone_verified: Boolean(user.isPhoneVerified),
            provider: user.provider || 'clerk',
            registered_date: user.createdAt.toISOString(),
            last_login: user.lastLoginAt ? user.lastLoginAt.toISOString() : null,
            is_anonymized: Boolean(user.isAnonymized),
            total_orders: orders.length,
            total_spend: totalSpend,
        },
        addresses: addresses.map(a => ({
            id: String(a._id),
            label: a.label || 'Home',
            full_name: a.fullName,
            phone: a.phone,
            address_line_1: a.addressLine1,
            address_line_2: a.addressLine2 || null,
            city: a.city,
            state: a.state || null,
            postal_code: a.postalCode || null,
            country: a.country || 'Bangladesh',
            is_default: Boolean(a.isDefault),
        })),
        orders: orders.map(o => ({
            id: String(o._id),
            order_number: o.orderNumber,
            status: o.status,
            payment_status: o.paymentStatus,
            payment_method: o.paymentMethod || null,
            total: o.total,
            currency: o.currency || 'BDT',
            created_at: o.createdAt.toISOString(),
            item_count: (o.orderItems || []).reduce((sum: number, it: { quantity: number }) => sum + it.quantity, 0),
            items: (o.orderItems || []).map((it: { productName: string; quantity: number; unitPrice: number }) => ({
                name: it.productName,
                quantity: it.quantity,
                price: it.unitPrice,
            })),
        })),
        reviews: reviews.map(r => ({
            id: String(r._id),
            product_id: String(r.productId),
            rating: r.rating,
            title: r.title || null,
            body: r.body || null,
            status: r.status,
            is_verified: Boolean(r.isVerified),
            is_approved: Boolean(r.isApproved),
            helpful_count: r.helpfulCount || 0,
            report_count: r.reportCount || 0,
            created_at: r.createdAt.toISOString(),
        })),
        reports: {
            filed: filedList,
            received: receivedList,
        },
        status_history: (user.statusHistory || []).map(sh => ({
            status: sh.status,
            note: sh.note || null,
            changed_by: sh.changedBy || null,
            created_at: sh.createdAt.toISOString(),
        })),
        audit_notes: auditLogs.map(al => ({
            id: String(al._id),
            action: al.action,
            performed_by: al.performedBy || null,
            performed_at: al.performedAt.toISOString(),
            details: al.metadata || al.newData || null,
        })),
        rewards: {
            points: rewardPoints,
            tier: userTier.name,
            tier_key: userTier.key,
            transactions: rewardTxList.map(tx => ({
                id: String(tx._id),
                points: tx.points,
                type: tx.type,
                description: tx.description,
                created_at: tx.createdAt ? tx.createdAt.toISOString() : new Date().toISOString(),
            })),
        },
    };
}

export async function getGuestProfileDetails(guestIdOrPhone: string): Promise<GuestProfileDetails> {
    await connectToDatabase();
    const admin = await assertAdminPermission('view_customers');
    if (typeof guestIdOrPhone !== 'string' || !guestIdOrPhone.trim()) {
        throw new Error('Invalid guest ID');
    }
    const cleanGuestKey = guestIdOrPhone.trim();

    const guestOrClauses: Record<string, unknown>[] = [
        { phone: cleanGuestKey },
    ];
    if (isValidMongoId(cleanGuestKey)) {
        guestOrClauses.unshift({ _id: cleanGuestKey });
    }
    const normalizedGuestPhone = normalizePhoneNumber(cleanGuestKey);
    if (normalizedGuestPhone) {
        guestOrClauses.push({ phone: normalizedGuestPhone });
    }

    const guest = await Guest.findOne({
        $or: guestOrClauses,
    }).lean();

    if (!guest) {
        throw new Error('Guest record not found');
    }

    const orders = await Order.find({
        $or: [
            { _id: { $in: guest.orderIds } },
            { shippingPhone: guest.phone },
        ],
        isDeleted: { $ne: true },
    }).sort({ createdAt: -1 }).lean();

    // Log guest profile view
    await AuditLog.create({
        tableName: 'guests',
        recordId: String(guest._id),
        action: 'VIEW',
        performedBy: admin.id,
        metadata: {
            adminEmail: admin.email,
            note: 'Guest profile viewed in admin modal',
        },
        performedAt: new Date(),
    });

    return {
        guest: {
            id: String(guest._id),
            name: guest.name || 'Guest User',
            phone: guest.phone, // Unmasked for modal view
            email: guest.email || null,
            status: (guest.status as 'active' | 'suspended') || 'active',
            first_seen: guest.firstSeen.toISOString(),
            last_seen: guest.lastSeen.toISOString(),
            order_count: guest.orderCount || orders.length,
            total_spend: guest.totalSpend || orders.reduce((sum, o) => sum + (o.total || 0), 0),
            is_merged: Boolean(guest.isMerged),
            merged_to_user_id: guest.mergedToUserId || null,
            merged_at: guest.mergedAt ? guest.mergedAt.toISOString() : null,
        },
        addresses: (guest.addresses || []).map(a => ({
            full_name: a.fullName,
            phone: a.phone,
            address_line_1: a.addressLine1,
            address_line_2: a.addressLine2 || null,
            city: a.city,
            state: a.state || null,
            postal_code: a.postalCode || null,
            country: a.country || 'Bangladesh',
            created_at: a.createdAt.toISOString(),
        })),
        orders: orders.map(o => ({
            id: String(o._id),
            order_number: o.orderNumber,
            status: o.status,
            payment_status: o.paymentStatus,
            payment_method: o.paymentMethod || null,
            total: o.total,
            currency: o.currency || 'BDT',
            created_at: o.createdAt.toISOString(),
        })),
        change_history: (guest.changeHistory || []).map(ch => ({
            field: ch.field,
            old_value: ch.oldValue || null,
            new_value: ch.newValue || null,
            changed_at: ch.changedAt.toISOString(),
            reason: ch.reason || null,
        })),
        order_metadata: (guest.orderMetadata || []).map(om => ({
            order_id: om.orderId,
            ip: om.ip || null,
            user_agent: om.userAgent || null,
            created_at: om.createdAt.toISOString(),
        })),
    };
}

export async function suspendUser(userId: string, reason: string): Promise<{ success: boolean; error: string | null }> {
    await connectToDatabase();
    try {
        const admin = await assertAdminPermission('suspend_users');
        if (typeof userId !== 'string' || !userId.trim()) {
            return { success: false, error: 'Invalid user ID' };
        }
        const cleanUserId = userId.trim();
        const cleanReason = typeof reason === 'string' && reason.trim()
            ? sanitizeNoSql(reason.trim())
            : 'Suspended by administrator';

        const orClauses: Record<string, unknown>[] = [{ clerkId: cleanUserId }];
        if (isValidMongoId(cleanUserId)) orClauses.unshift({ _id: cleanUserId });

        const user = await User.findOne({ $or: orClauses });

        if (!user) return { success: false, error: 'User not found' };
        const targetRole = (user.role || 'customer').toLowerCase();
        if (targetRole === 'admin' || targetRole === 'superadmin') {
            return { success: false, error: 'Cannot suspend an administrator account' };
        }

        user.status = 'suspended';
        user.statusHistory.push({
            status: 'suspended',
            note: cleanReason,
            changedBy: admin.id,
            createdAt: new Date(),
        });
        await user.save();

        await AuditLog.create({
            tableName: 'users',
            recordId: String(user._id),
            action: 'SUSPEND',
            newData: { status: 'suspended', reason: cleanReason },
            performedBy: admin.id,
            performedAt: new Date(),
        });

        return { success: true, error: null };
    } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : 'Failed to suspend user' };
    }
}

export async function reactivateUser(userId: string, note?: string): Promise<{ success: boolean; error: string | null }> {
    await connectToDatabase();
    try {
        const admin = await assertAdminPermission('suspend_users');
        if (typeof userId !== 'string' || !userId.trim()) {
            return { success: false, error: 'Invalid user ID' };
        }
        const cleanUserId = userId.trim();
        const cleanNote = typeof note === 'string' && note.trim()
            ? sanitizeNoSql(note.trim())
            : 'Reactivated by administrator';

        const orClauses: Record<string, unknown>[] = [{ clerkId: cleanUserId }];
        if (isValidMongoId(cleanUserId)) orClauses.unshift({ _id: cleanUserId });

        const user = await User.findOne({ $or: orClauses });

        if (!user) return { success: false, error: 'User not found' };

        user.status = 'active';
        user.statusHistory.push({
            status: 'active',
            note: cleanNote,
            changedBy: admin.id,
            createdAt: new Date(),
        });
        await user.save();

        await AuditLog.create({
            tableName: 'users',
            recordId: String(user._id),
            action: 'REACTIVATE',
            newData: { status: 'active', note: cleanNote },
            performedBy: admin.id,
            performedAt: new Date(),
        });

        return { success: true, error: null };
    } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : 'Failed to reactivate user' };
    }
}

export async function suspendGuest(guestId: string, reason: string): Promise<{ success: boolean; error: string | null }> {
    await connectToDatabase();
    try {
        const admin = await assertAdminPermission('suspend_users');
        if (!isValidMongoId(guestId)) return { success: false, error: 'Invalid guest ID' };
        const cleanReason = sanitizeNoSql(reason) || 'Suspended by administrator';

        const guest = await Guest.findById(guestId);
        if (!guest) return { success: false, error: 'Guest not found' };

        const prevStatus = guest.status || 'active';
        guest.status = 'suspended';
        guest.changeHistory.push({
            field: 'status',
            oldValue: prevStatus,
            newValue: 'suspended',
            changedAt: new Date(),
            reason: cleanReason,
        });
        await guest.save();

        await AuditLog.create({
            tableName: 'guests',
            recordId: String(guest._id),
            action: 'SUSPEND',
            newData: { status: 'suspended', reason: cleanReason },
            performedBy: admin.id,
            performedAt: new Date(),
        });

        return { success: true, error: null };
    } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : 'Failed to suspend guest' };
    }
}

export async function reactivateGuest(guestId: string, note?: string): Promise<{ success: boolean; error: string | null }> {
    await connectToDatabase();
    try {
        const admin = await assertAdminPermission('suspend_users');
        if (!isValidMongoId(guestId)) return { success: false, error: 'Invalid guest ID' };
        const cleanNote = sanitizeNoSql(note) || 'Reactivated by administrator';

        const guest = await Guest.findById(guestId);
        if (!guest) return { success: false, error: 'Guest not found' };

        const prevStatus = guest.status || 'suspended';
        guest.status = 'active';
        guest.changeHistory.push({
            field: 'status',
            oldValue: prevStatus,
            newValue: 'active',
            changedAt: new Date(),
            reason: cleanNote,
        });
        await guest.save();

        await AuditLog.create({
            tableName: 'guests',
            recordId: String(guest._id),
            action: 'REACTIVATE',
            newData: { status: 'active', note: cleanNote },
            performedBy: admin.id,
            performedAt: new Date(),
        });

        return { success: true, error: null };
    } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : 'Failed to reactivate guest' };
    }
}

export async function exportCustomerData(id: string, isGuest: boolean): Promise<{ data: string | null; error: string | null }> {
    await connectToDatabase();
    try {
        const admin = await assertAdminPermission('export_data');

        let exportPayload: Record<string, unknown> = {};

        if (isGuest) {
            const guestDetails = await getGuestProfileDetails(id);
            exportPayload = {
                type: 'guest',
                profile: guestDetails.guest,
                addresses: guestDetails.addresses,
                orders: guestDetails.orders,
                changeHistory: guestDetails.change_history,
            };
            await AuditLog.create({
                tableName: 'guests',
                recordId: id,
                action: 'EXPORT',
                performedBy: admin.id,
                performedAt: new Date(),
            });
        } else {
            const userDetails = await getUserProfileDetails(id);
            // Strict security: omit passwords, hashes, card info
            exportPayload = {
                type: 'registered_user',
                profile: userDetails.user,
                addresses: userDetails.addresses,
                orders: userDetails.orders,
                reviews: userDetails.reviews,
                statusHistory: userDetails.status_history,
            };
            await AuditLog.create({
                tableName: 'users',
                recordId: id,
                action: 'EXPORT',
                performedBy: admin.id,
                performedAt: new Date(),
            });
        }

        return { data: JSON.stringify(exportPayload, null, 2), error: null };
    } catch (err) {
        return { data: null, error: err instanceof Error ? err.message : 'Failed to export customer data' };
    }
}

export async function anonymizeCustomer(userId: string): Promise<{ success: boolean; error: string | null }> {
    await connectToDatabase();
    try {
        const admin = await assertAdminPermission('anonymize_users');
        if (typeof userId !== 'string' || !userId.trim()) {
            return { success: false, error: 'Invalid user ID' };
        }
        const cleanUserId = userId.trim();

        const orClauses: Record<string, unknown>[] = [{ clerkId: cleanUserId }];
        if (isValidMongoId(cleanUserId)) orClauses.unshift({ _id: cleanUserId });

        const user = await User.findOne({ $or: orClauses });

        if (!user) return { success: false, error: 'User not found' };
        const targetRole = (user.role || 'customer').toLowerCase();
        if (targetRole === 'admin' || targetRole === 'superadmin') {
            return { success: false, error: 'Cannot anonymize an administrator account' };
        }

        const uId = String(user._id);

        // Anonymize personal info
        user.fullName = 'Anonymized User';
        user.displayName = 'Anonymized';
        user.email = `anonymized_${uId}@valleycentia.local`;
        user.phone = null;
        user.avatarUrl = null;
        user.password = undefined;
        user.dateOfBirth = null;
        user.gender = null;
        user.status = 'suspended';
        user.isAnonymized = true;
        user.statusHistory.push({
            status: 'suspended',
            note: 'Account anonymized under privacy request',
            changedBy: admin.id,
            createdAt: new Date(),
        });
        await user.save();

        // Clear user addresses
        await Address.deleteMany({ userId: { $in: [uId, user.clerkId].filter(Boolean) } });

        await AuditLog.create({
            tableName: 'users',
            recordId: uId,
            action: 'ANONYMIZE',
            newData: { anonymizedAt: new Date() },
            performedBy: admin.id,
            performedAt: new Date(),
        });

        return { success: true, error: null };
    } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : 'Failed to anonymize user' };
    }
}

function isValidMongoId(str: string): boolean {
    return /^[0-9a-fA-F]{24}$/.test(str);
}

// ---------------------------------------------------------------------------
// EMPLOYEE MANAGEMENT (Staff OMS Accounts, Posts, Credentials & Permissions)
// ---------------------------------------------------------------------------

export interface AdminEmployeeDto {
    id: string;
    fullName: string;
    username: string;
    email: string;
    phone: string | null;
    post: string;
    department: string;
    employeeCode: string;
    orderCapacity: number;
    openOrdersCount: number;
    status: 'active' | 'suspended';
    permissions: StaffPermission[];
    mustChangePassword: boolean;
    passwordChangedAt: string | null;
    lastLoginAt: string | null;
    createdAt: string;
}

export interface CreateEmployeeInput {
    fullName: string;
    post: string;
    department?: string;
    email?: string;
    phone?: string;
    orderCapacity?: number;
    permissions: string[];
}

export interface UpdateEmployeeInput {
    fullName?: string;
    post?: string;
    department?: string;
    email?: string;
    phone?: string;
    orderCapacity?: number;
    permissions?: string[];
    status?: 'active' | 'suspended';
}

const EMPLOYEE_OPEN_ORDER_STATUSES = [
    'pending',
    'incomplete',
    'on_hold',
    'scheduled',
    'confirmed',
    'processing',
];

function mapEmployeeUserToDto(
    userDoc: Record<string, any>,
    openOrdersCount: number
): AdminEmployeeDto {
    const profile = (userDoc.employeeProfile || {}) as Record<string, any>;
    return {
        id: String(userDoc._id),
        fullName: String(userDoc.fullName || userDoc.displayName || userDoc.username || userDoc.email || 'Employee'),
        username: String(userDoc.username || ''),
        email: String(userDoc.email || ''),
        phone: userDoc.phone ? String(userDoc.phone) : null,
        post: String(profile.post || 'Staff Executive'),
        department: String(profile.department || 'Operations'),
        employeeCode: String(profile.employeeCode || ''),
        orderCapacity: Number(profile.orderCapacity) > 0 ? Number(profile.orderCapacity) : 50,
        openOrdersCount,
        status: userDoc.status === 'suspended' ? 'suspended' : 'active',
        permissions: sanitizeStaffPermissions(userDoc.permissions),
        mustChangePassword: Boolean(profile.mustChangePassword),
        passwordChangedAt: profile.passwordChangedAt ? toSafeIsoString(profile.passwordChangedAt) : null,
        lastLoginAt: userDoc.lastLoginAt ? toSafeIsoString(userDoc.lastLoginAt) : null,
        createdAt: toSafeIsoString(userDoc.createdAt),
    };
}

export async function getAdminEmployees(): Promise<{
    employees: AdminEmployeeDto[];
    error: string | null;
}> {
    await connectToDatabase();
    try {
        await assertAdmin('admin:employees_manage');
        const staffUsers = await User.find({ role: 'staff' }).sort({ createdAt: -1 }).lean();
        const userIds = staffUsers.map((u) => u._id);

        const openOrderAgg = userIds.length > 0
            ? await Order.aggregate([
                  {
                      $match: {
                          isDeleted: { $ne: true },
                          'assignedTo.userId': { $in: userIds },
                          status: { $in: EMPLOYEE_OPEN_ORDER_STATUSES },
                      },
                  },
                  { $group: { _id: '$assignedTo.userId', count: { $sum: 1 } } },
              ])
            : [];
        const openCountMap = new Map<string, number>(
            openOrderAgg.map((row: { _id: unknown; count: number }) => [String(row._id), Number(row.count) || 0])
        );

        const employees = staffUsers.map((u) =>
            mapEmployeeUserToDto(u as unknown as Record<string, any>, openCountMap.get(String(u._id)) || 0)
        );
        return { employees, error: null };
    } catch (err) {
        return { employees: [], error: err instanceof Error ? err.message : 'Failed to load employees' };
    }
}

export async function createAdminEmployee(rawInput: CreateEmployeeInput): Promise<{
    success: boolean;
    employee?: AdminEmployeeDto;
    credentials?: { username: string; password: string; email: string };
    error?: string;
}> {
    await connectToDatabase();
    try {
        const admin = await assertAdmin('admin:employees_manage');
        const cleanInput = sanitizeNoSql(rawInput);

        const fullName = String(cleanInput.fullName || '').trim();
        const post = String(cleanInput.post || '').trim() || 'Fulfillment Executive';
        const department = String(cleanInput.department || '').trim() || 'Operations';
        const phone = cleanInput.phone ? String(cleanInput.phone).trim() : null;
        const orderCapacity = Math.max(1, Math.min(500, Number(cleanInput.orderCapacity) || 50));
        const permissions = sanitizeStaffPermissions(cleanInput.permissions);

        if (admin.role === 'staff') {
            const unheld = permissions.filter((p) => !admin.permissions.includes(p));
            if (unheld.length > 0) {
                return { success: false, error: 'You cannot assign permissions you do not hold yourself.' };
            }
        }

        if (fullName.length < 2) {
            return { success: false, error: 'Employee name must be at least 2 characters.' };
        }

        const existingUsers = await User.find({ username: { $ne: null } }).select('username').lean();
        const baseUsername = generateBaseUsername(fullName);
        const username = resolveUniqueUsername(
            baseUsername,
            existingUsers.map((u) => String((u as { username?: string | null }).username || ''))
        );

        let email = cleanInput.email ? String(cleanInput.email).trim().toLowerCase() : '';
        if (!email) {
            email = `${username}@staff.valleycentia.local`;
        }
        const emailExists = await User.findOne({ email }).select('_id').lean();
        if (emailExists) {
            return { success: false, error: `An account with email "${email}" already exists.` };
        }

        const staffCount = await User.countDocuments({ role: 'staff' });
        const employeeCode = `EMP-${1001 + staffCount}`;
        const rawSixDigitPassword = generateRandomSixDigitPassword();

        const created = await User.create({
            email,
            username,
            password: rawSixDigitPassword,
            fullName,
            displayName: fullName,
            phone,
            role: 'staff',
            status: 'active',
            permissions,
            isEmailVerified: true,
            provider: 'credentials',
            employeeProfile: {
                employeeCode,
                post,
                department,
                orderCapacity,
                mustChangePassword: true,
                passwordChangedAt: null,
                createdBy: admin.email || admin.id,
            },
        });

        await OmsAgent.findOneAndUpdate(
            { userId: created._id },
            {
                $set: {
                    userId: created._id,
                    name: fullName,
                    email,
                    username,
                    post,
                    active: true,
                    capacity: orderCapacity,
                },
                $setOnInsert: {
                    lastAssignedAt: new Date(),
                },
            },
            { upsert: true, new: true }
        );

        await AuditLog.create({
            tableName: 'users',
            recordId: String(created._id),
            action: 'INSERT',
            newData: { role: 'staff', username, post, department, permissions },
            performedBy: admin.id,
            performedAt: new Date(),
        });

        await notifyOmsPanel(['orders']).catch(() => {});
        revalidatePath('/admin/employees');

        return {
            success: true,
            employee: mapEmployeeUserToDto(created.toObject() as unknown as Record<string, any>, 0),
            credentials: {
                username,
                password: rawSixDigitPassword,
                email,
            },
        };
    } catch (err) {
        return {
            success: false,
            error: err instanceof Error ? err.message : 'Failed to create employee',
        };
    }
}

export async function updateAdminEmployee(
    employeeId: string,
    rawInput: UpdateEmployeeInput
): Promise<{ success: boolean; employee?: AdminEmployeeDto; error?: string }> {
    await connectToDatabase();
    try {
        const admin = await assertAdmin('admin:employees_manage');
        if (!isValidMongoId(employeeId)) {
            return { success: false, error: 'Invalid employee ID' };
        }
        const cleanInput = sanitizeNoSql(rawInput);

        const user = await User.findOne({ _id: employeeId, role: 'staff' });
        if (!user) {
            return { success: false, error: 'Employee account not found' };
        }

        if (typeof cleanInput.fullName === 'string' && cleanInput.fullName.trim().length >= 2) {
            const cleanName = cleanInput.fullName.trim();
            user.fullName = cleanName;
            user.displayName = cleanName;
        }
        if (cleanInput.phone !== undefined) {
            user.phone = cleanInput.phone ? String(cleanInput.phone).trim() : null;
        }
        if (typeof cleanInput.email === 'string' && cleanInput.email.trim()) {
            const nextEmail = cleanInput.email.trim().toLowerCase();
            if (nextEmail !== user.email) {
                const dup = await User.findOne({ email: nextEmail, _id: { $ne: user._id } }).select('_id').lean();
                if (dup) {
                    return { success: false, error: `Email "${nextEmail}" is already in use.` };
                }
                user.email = nextEmail;
            }
        }
        if (Array.isArray(cleanInput.permissions)) {
            const nextPerms = sanitizeStaffPermissions(cleanInput.permissions);
            if (admin.role === 'staff') {
                const unheld = nextPerms.filter((p) => !admin.permissions.includes(p));
                if (unheld.length > 0) {
                    return { success: false, error: 'You cannot assign permissions you do not hold yourself.' };
                }
            }
            user.permissions = nextPerms;
        }
        if (cleanInput.status === 'active' || cleanInput.status === 'suspended') {
            user.status = cleanInput.status;
        }

        const currentProfile = user.employeeProfile || {};
        user.employeeProfile = {
            employeeCode: currentProfile.employeeCode || null,
            post: typeof cleanInput.post === 'string' && cleanInput.post.trim()
                ? cleanInput.post.trim()
                : (currentProfile.post || 'Fulfillment Executive'),
            department: typeof cleanInput.department === 'string' && cleanInput.department.trim()
                ? cleanInput.department.trim()
                : (currentProfile.department || 'Operations'),
            orderCapacity: cleanInput.orderCapacity !== undefined
                ? Math.max(1, Math.min(500, Number(cleanInput.orderCapacity) || 50))
                : (currentProfile.orderCapacity || 50),
            mustChangePassword: Boolean(currentProfile.mustChangePassword),
            passwordChangedAt: currentProfile.passwordChangedAt || null,
            createdBy: currentProfile.createdBy || null,
        };

        await user.save();

        await OmsAgent.findOneAndUpdate(
            { userId: user._id },
            {
                $set: {
                    name: user.fullName || user.username || user.email,
                    email: user.email,
                    username: user.username || null,
                    post: user.employeeProfile.post || null,
                    active: user.status === 'active',
                    capacity: user.employeeProfile.orderCapacity || 50,
                },
                $setOnInsert: {
                    lastAssignedAt: new Date(),
                },
            },
            { upsert: true }
        );

        await AuditLog.create({
            tableName: 'users',
            recordId: String(user._id),
            action: 'UPDATE',
            newData: {
                fullName: user.fullName,
                post: user.employeeProfile.post,
                status: user.status,
                permissions: user.permissions,
            },
            performedBy: admin.id,
            performedAt: new Date(),
        });

        await notifyOmsPanel(['orders']).catch(() => {});
        revalidatePath('/admin/employees');

        const openCount = await Order.countDocuments({
            isDeleted: { $ne: true },
            'assignedTo.userId': user._id,
            status: { $in: EMPLOYEE_OPEN_ORDER_STATUSES },
        });

        return {
            success: true,
            employee: mapEmployeeUserToDto(user.toObject() as unknown as Record<string, any>, openCount),
        };
    } catch (err) {
        return {
            success: false,
            error: err instanceof Error ? err.message : 'Failed to update employee',
        };
    }
}

export async function resetAdminEmployeePassword(employeeId: string): Promise<{
    success: boolean;
    username?: string;
    password?: string;
    email?: string;
    error?: string;
}> {
    await connectToDatabase();
    try {
        const admin = await assertAdmin('admin:employees_manage');
        if (!isValidMongoId(employeeId)) {
            return { success: false, error: 'Invalid employee ID' };
        }
        const user = await User.findOne({ _id: employeeId, role: 'staff' }).select('+password');
        if (!user) {
            return { success: false, error: 'Employee account not found' };
        }

        const newSixDigit = generateRandomSixDigitPassword();
        user.password = newSixDigit;
        user.employeeProfile = {
            ...(user.employeeProfile || {}),
            mustChangePassword: true,
            passwordChangedAt: null,
        };
        await user.save();

        await AuditLog.create({
            tableName: 'users',
            recordId: String(user._id),
            action: 'UPDATE',
            newData: { resetPassword: true, username: user.username },
            performedBy: admin.id,
            performedAt: new Date(),
        });

        revalidatePath('/admin/employees');
        return {
            success: true,
            username: user.username || user.email,
            password: newSixDigit,
            email: user.email,
        };
    } catch (err) {
        return {
            success: false,
            error: err instanceof Error ? err.message : 'Failed to reset password',
        };
    }
}

export async function toggleAdminEmployeeStatus(
    employeeId: string,
    status: 'active' | 'suspended'
): Promise<{ success: boolean; error?: string }> {
    await connectToDatabase();
    try {
        const admin = await assertAdmin('admin:employees_manage');
        if (!isValidMongoId(employeeId)) {
            return { success: false, error: 'Invalid employee ID' };
        }
        const user = await User.findOne({ _id: employeeId, role: 'staff' });
        if (!user) {
            return { success: false, error: 'Employee account not found' };
        }

        user.status = status;
        user.statusHistory.push({
            status,
            note: status === 'suspended' ? 'Suspended by admin via Employee Management' : 'Re-activated by admin',
            changedBy: admin.id,
            createdAt: new Date(),
        });
        await user.save();

        await OmsAgent.updateOne({ userId: user._id }, { $set: { active: status === 'active' } });

        await AuditLog.create({
            tableName: 'users',
            recordId: String(user._id),
            action: status === 'suspended' ? 'SUSPEND' : 'ACTIVATE',
            newData: { status },
            performedBy: admin.id,
            performedAt: new Date(),
        });

        await notifyOmsPanel(['orders']).catch(() => {});
        revalidatePath('/admin/employees');
        return { success: true };
    } catch (err) {
        return {
            success: false,
            error: err instanceof Error ? err.message : 'Failed to update employee status',
        };
    }
}
