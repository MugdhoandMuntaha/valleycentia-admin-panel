/**
 * Rewards membership configuration, tier ladder thresholds, and utility functions.
 * Rules:
 * - 1 reward point earned per ৳100 of eligible order amount after delivery.
 * - 7 Tiers:
 *   1. Bronze: 0 points (starts here)
 *   2. Silver: 100 points (~৳10,000)
 *   3. Gold: 300 points (~৳30,000)
 *   4. Diamond: 700 points (~৳70,000)
 *   5. Platinum: 1,500 points (~৳150,000)
 *   6. VIP: 3,000 points (~৳300,000)
 *   7. Centia Code Black: 6,000 points (~৳600,000)
 */

export type TierKey = 'bronze' | 'silver' | 'gold' | 'diamond' | 'platinum' | 'vip' | 'centia_black';
export type TierName = 'Bronze' | 'Silver' | 'Gold' | 'Diamond' | 'Platinum' | 'VIP' | 'Centia Code Black';
export type RewardTierName = TierName;

export interface TierTheme {
    gradient: string;
    bgGradient: string;
    border: string;
    cardBorder: string;
    textColor: string;
    subtextColor: string;
    accentColor: string;
    textAccent: string;
    badgeBg: string;
    badgeText: string;
    progressBg: string;
    progressBar: string;
    progressFill: string;
    actionBtnBg: string;
    actionBtnText: string;
    actionBtnBorder: string;
    isDarkTheme: boolean;
}

export interface RewardTier {
    key: TierKey;
    name: TierName;
    minPoints: number;
    nextTierKey: TierKey | null;
    nextTierName: TierName | null;
    nextTier?: TierName | null;
    tagline: string;
    benefits: string[];
    theme: TierTheme;
}

export type TierDefinition = RewardTier;

export const REWARD_TIERS: RewardTier[] = [
    {
        key: 'bronze',
        name: 'Bronze',
        minPoints: 0,
        nextTierKey: 'silver',
        nextTierName: 'Silver',
        nextTier: 'Silver',
        tagline: 'Welcome to Valley Centia Rewards. Earn points on every delivered order.',
        benefits: [
            '1 Point per ৳100 spent on delivered orders',
            'Access to member-only promotions',
            'Order tracking & invoice history',
        ],
        theme: {
            gradient: 'linear-gradient(135deg, #24140e 0%, #3a2217 50%, #4a2c1e 100%)',
            bgGradient: 'linear-gradient(135deg, #24140e 0%, #3a2217 50%, #4a2c1e 100%)',
            border: '1px solid rgba(180, 115, 80, 0.35)',
            cardBorder: 'rgba(180, 115, 80, 0.35)',
            textColor: '#ffffff',
            subtextColor: 'rgba(255, 255, 255, 0.75)',
            accentColor: '#f59e0b',
            textAccent: '#f59e0b',
            badgeBg: 'rgba(245, 158, 11, 0.15)',
            badgeText: '#f59e0b',
            progressBg: 'rgba(0, 0, 0, 0.4)',
            progressBar: '#f59e0b',
            progressFill: 'linear-gradient(90deg, #b45309, #f59e0b)',
            actionBtnBg: 'rgba(255, 255, 255, 0.1)',
            actionBtnText: '#ffffff',
            actionBtnBorder: '1px solid rgba(255, 255, 255, 0.15)',
            isDarkTheme: true,
        },
    },
    {
        key: 'silver',
        name: 'Silver',
        minPoints: 100,
        nextTierKey: 'gold',
        nextTierName: 'Gold',
        nextTier: 'Gold',
        tagline: 'Standard membership with base rewards on every delivered purchase.',
        benefits: [
            '1 Point per ৳100 spent on delivered orders',
            'Standard customer support priority',
            'Seasonal discount early access',
        ],
        theme: {
            gradient: 'linear-gradient(135deg, #f1f5f9 0%, #e2e8f0 50%, #cbd5e1 100%)',
            bgGradient: 'linear-gradient(135deg, #f1f5f9 0%, #e2e8f0 50%, #cbd5e1 100%)',
            border: '1px solid rgba(148, 163, 184, 0.6)',
            cardBorder: 'rgba(148, 163, 184, 0.6)',
            textColor: '#0f172a',
            subtextColor: '#334155',
            accentColor: '#1e293b',
            textAccent: '#1e293b',
            badgeBg: 'rgba(15, 23, 42, 0.08)',
            badgeText: '#0f172a',
            progressBg: 'rgba(15, 23, 42, 0.15)',
            progressBar: '#0f172a',
            progressFill: 'linear-gradient(90deg, #64748b, #0f172a)',
            actionBtnBg: '#ffffff',
            actionBtnText: '#0f172a',
            actionBtnBorder: '1px solid rgba(15, 23, 42, 0.15)',
            isDarkTheme: false,
        },
    },
    {
        key: 'gold',
        name: 'Gold',
        minPoints: 300,
        nextTierKey: 'diamond',
        nextTierName: 'Diamond',
        nextTier: 'Diamond',
        tagline: 'Preferred status with expedited processing and priority perks.',
        benefits: [
            '1.1x Point multiplier on select campaigns',
            'Priority customer support',
            'Early access to limited flash sales',
        ],
        theme: {
            gradient: 'linear-gradient(135deg, #fef08a 0%, #fde047 45%, #eab308 100%)',
            bgGradient: 'linear-gradient(135deg, #fef08a 0%, #fde047 45%, #eab308 100%)',
            border: '1px solid rgba(202, 138, 4, 0.6)',
            cardBorder: 'rgba(202, 138, 4, 0.6)',
            textColor: '#451a03',
            subtextColor: '#78350f',
            accentColor: '#78350f',
            textAccent: '#78350f',
            badgeBg: 'rgba(120, 53, 15, 0.12)',
            badgeText: '#451a03',
            progressBg: 'rgba(69, 26, 3, 0.18)',
            progressBar: '#451a03',
            progressFill: 'linear-gradient(90deg, #b45309, #451a03)',
            actionBtnBg: '#ffffff',
            actionBtnText: '#451a03',
            actionBtnBorder: '1px solid rgba(120, 53, 15, 0.25)',
            isDarkTheme: false,
        },
    },
    {
        key: 'diamond',
        name: 'Diamond',
        minPoints: 700,
        nextTierKey: 'platinum',
        nextTierName: 'Platinum',
        nextTier: 'Platinum',
        tagline: 'Elevated luxury status with personal styling and preview privileges.',
        benefits: [
            '1.25x Point multiplier on signature collections',
            'Free standard delivery on all orders over ৳1,000',
            'Dedicated WhatsApp concierge',
        ],
        theme: {
            gradient: 'linear-gradient(135deg, #e0f2fe 0%, #bae6fd 50%, #7dd3fc 100%)',
            bgGradient: 'linear-gradient(135deg, #e0f2fe 0%, #bae6fd 50%, #7dd3fc 100%)',
            border: '1px solid rgba(56, 189, 248, 0.5)',
            cardBorder: 'rgba(56, 189, 248, 0.5)',
            textColor: '#0c4a6e',
            subtextColor: '#0369a1',
            accentColor: '#0369a1',
            textAccent: '#0369a1',
            badgeBg: 'rgba(3, 105, 161, 0.12)',
            badgeText: '#0c4a6e',
            progressBg: 'rgba(12, 74, 110, 0.18)',
            progressBar: '#0c4a6e',
            progressFill: 'linear-gradient(90deg, #0284c7, #0c4a6e)',
            actionBtnBg: '#ffffff',
            actionBtnText: '#0c4a6e',
            actionBtnBorder: '1px solid rgba(3, 105, 161, 0.25)',
            isDarkTheme: false,
        },
    },
    {
        key: 'platinum',
        name: 'Platinum',
        minPoints: 1500,
        nextTierKey: 'vip',
        nextTierName: 'VIP',
        nextTier: 'VIP',
        tagline: 'Elite tier with bespoke packaging and exclusive seasonal previews.',
        benefits: [
            '1.5x Point multiplier across all product categories',
            'Complimentary express shipping on all orders',
            'Exclusive VIP event invitations',
            'No-questions-asked 14-day returns',
        ],
        theme: {
            gradient: 'linear-gradient(135deg, #f8fafc 0%, #f1f5f9 50%, #e2e8f0 100%)',
            bgGradient: 'linear-gradient(135deg, #f8fafc 0%, #f1f5f9 50%, #e2e8f0 100%)',
            border: '1px solid rgba(203, 213, 225, 0.8)',
            cardBorder: 'rgba(203, 213, 225, 0.8)',
            textColor: '#1e293b',
            subtextColor: '#334155',
            accentColor: '#334155',
            textAccent: '#334155',
            badgeBg: 'rgba(30, 41, 59, 0.08)',
            badgeText: '#1e293b',
            progressBg: 'rgba(30, 41, 59, 0.15)',
            progressBar: '#1e293b',
            progressFill: 'linear-gradient(90deg, #475569, #0f172a)',
            actionBtnBg: '#ffffff',
            actionBtnText: '#1e293b',
            actionBtnBorder: '1px solid rgba(30, 41, 59, 0.2)',
            isDarkTheme: false,
        },
    },
    {
        key: 'vip',
        name: 'VIP',
        minPoints: 3000,
        nextTierKey: 'centia_black',
        nextTierName: 'Centia Code Black',
        nextTier: 'Centia Code Black',
        tagline: 'Prestige membership with personal client advisor and custom fittings.',
        benefits: [
            '1.75x Point multiplier',
            'Personal luxury concierge desk',
            'Private collection previews & pre-orders',
            'Complimentary bespoke gift packaging',
        ],
        theme: {
            gradient: 'linear-gradient(135deg, #2e1065 0%, #3b0764 50%, #4c1d95 100%)',
            bgGradient: 'linear-gradient(135deg, #2e1065 0%, #3b0764 50%, #4c1d95 100%)',
            border: '1px solid rgba(168, 85, 247, 0.35)',
            cardBorder: 'rgba(168, 85, 247, 0.35)',
            textColor: '#ffffff',
            subtextColor: 'rgba(255, 255, 255, 0.8)',
            accentColor: '#c084fc',
            textAccent: '#c084fc',
            badgeBg: 'rgba(168, 85, 247, 0.18)',
            badgeText: '#c084fc',
            progressBg: 'rgba(0, 0, 0, 0.4)',
            progressBar: '#c084fc',
            progressFill: 'linear-gradient(90deg, #9333ea, #e9d5ff)',
            actionBtnBg: 'rgba(255, 255, 255, 0.1)',
            actionBtnText: '#ffffff',
            actionBtnBorder: '1px solid rgba(168, 85, 247, 0.35)',
            isDarkTheme: true,
        },
    },
    {
        key: 'centia_black',
        name: 'Centia Code Black',
        minPoints: 6000,
        nextTierKey: null,
        nextTierName: null,
        nextTier: null,
        tagline: 'The pinnacle of Valley Centia membership. Unmatched privileges and bespoke atelier access.',
        benefits: [
            '2.0x Point multiplier on all purchases',
            'Unlimited free priority express delivery',
            'Direct access to Valley Centia Creative Director',
            'Invitation to annual private gala & trunk shows',
            'Complimentary bespoke alterations & personal styling',
        ],
        theme: {
            gradient: 'linear-gradient(135deg, #090a0c 0%, #121417 50%, #1a1d22 100%)',
            bgGradient: 'linear-gradient(135deg, #090a0c 0%, #121417 50%, #1a1d22 100%)',
            border: '1px solid rgba(255, 255, 255, 0.25)',
            cardBorder: 'rgba(255, 255, 255, 0.25)',
            textColor: '#ffffff',
            subtextColor: 'rgba(255, 255, 255, 0.85)',
            accentColor: '#ffffff',
            textAccent: '#ffffff',
            badgeBg: 'rgba(255, 255, 255, 0.15)',
            badgeText: '#ffffff',
            progressBg: 'rgba(0, 0, 0, 0.5)',
            progressBar: '#ffffff',
            progressFill: 'linear-gradient(90deg, #64748b, #ffffff)',
            actionBtnBg: 'rgba(255, 255, 255, 0.12)',
            actionBtnText: '#ffffff',
            actionBtnBorder: '1px solid rgba(255, 255, 255, 0.25)',
            isDarkTheme: true,
        },
    },
];

/**
 * Returns the active tier matching the point balance.
 */
export function getTierByPoints(points: number, customTiers?: RewardTier[]): RewardTier {
    const tiers = customTiers && customTiers.length > 0 ? customTiers : REWARD_TIERS;
    const safePoints = Math.max(0, points);
    for (let i = tiers.length - 1; i >= 0; i--) {
        if (safePoints >= tiers[i].minPoints) {
            return tiers[i];
        }
    }
    return tiers[0];
}

export interface TierProgressResult {
    currentTier: RewardTier;
    nextTier: RewardTier | null;
    points: number;
    pendingPoints: number;
    pointsIntoTier: number;
    tierRange: number;
    pointsToNextTier: number;
    amountToNextTier: number;
    earnedPercent: number;
    pendingPercent: number;
    totalBarPercent: number;
    progressPercent: number;
    isTopTier: boolean;
    willPromoteOnDelivery: boolean;
    nextTierAfterDelivery: RewardTier | null;
}

export type ProgressSummary = TierProgressResult;

export interface CarouselTier extends RewardTier {
    status: 'unlocked' | 'active' | 'locked';
    isCurrent: boolean;
    unlockedAt?: string | null;
    pointsToGo: number;
    amountToGo: number;
}

export function annotateTiersForCarousel(
    lifetimePoints: number,
    tiers: RewardTier[] = REWARD_TIERS,
    tierUnlockDates: Record<string, string> = {}
): CarouselTier[] {
    const safePoints = Math.max(0, lifetimePoints);
    const currentTier = getTierByPoints(safePoints, tiers);

    return tiers.map((tier) => {
        let status: 'unlocked' | 'active' | 'locked';
        let isCurrent = false;

        if (tier.key === currentTier.key) {
            status = 'active';
            isCurrent = true;
        } else if (tier.minPoints < currentTier.minPoints) {
            status = 'unlocked';
        } else {
            status = 'locked';
        }

        const pointsToGo = status === 'locked' ? Math.max(0, tier.minPoints - safePoints) : 0;
        const amountToGo = pointsToGo * 100;

        return {
            ...tier,
            status,
            isCurrent,
            unlockedAt: tierUnlockDates[tier.key] || tierUnlockDates[tier.name] || null,
            pointsToGo,
            amountToGo,
        };
    });
}

/**
 * Calculates current tier progress, points, and pending delivery impact on the tier bar.
 * Rules:
 * - Progress percentage = (lifetime points - current tier threshold) / (next tier threshold - current tier threshold)
 * - Striped pending percentage = clamped so (earnedPercent + pendingPercent) <= 100.
 * - Top tier: 100%, nextTier = null, isTopTier = true.
 */
export function calculateTierProgress(
    points: number,
    customTiers?: RewardTier[],
    pendingPoints = 0
): TierProgressResult {
    const tiers = customTiers && customTiers.length > 0 ? customTiers : REWARD_TIERS;
    const safePoints = Math.max(0, points);
    const safePending = Math.max(0, pendingPoints);
    const currentTier = getTierByPoints(safePoints, tiers);

    const nextTier = (currentTier.nextTierKey || currentTier.nextTierName || currentTier.nextTier)
        ? tiers.find((t) => t.key === currentTier.nextTierKey || t.name === currentTier.nextTierName || t.name === currentTier.nextTier) ?? null
        : null;

    if (!nextTier) {
        return {
            currentTier,
            nextTier: null,
            points: safePoints,
            pendingPoints: safePending,
            pointsIntoTier: 0,
            tierRange: 0,
            pointsToNextTier: 0,
            amountToNextTier: 0,
            earnedPercent: 100,
            pendingPercent: 0,
            totalBarPercent: 100,
            progressPercent: 100,
            isTopTier: true,
            willPromoteOnDelivery: false,
            nextTierAfterDelivery: null,
        };
    }

    const tierRange = nextTier.minPoints - currentTier.minPoints;
    if (tierRange <= 0) {
        return {
            currentTier,
            nextTier,
            points: safePoints,
            pendingPoints: safePending,
            pointsIntoTier: 0,
            tierRange: 0,
            pointsToNextTier: 0,
            amountToNextTier: 0,
            earnedPercent: 0,
            pendingPercent: 0,
            totalBarPercent: 0,
            progressPercent: 0,
            isTopTier: false,
            willPromoteOnDelivery: false,
            nextTierAfterDelivery: null,
        };
    }

    const pointsIntoTier = Math.max(0, safePoints - currentTier.minPoints);
    const earnedPercent = Math.min(100, Math.max(0, Math.round((pointsIntoTier / tierRange) * 100)));
    const pointsToNextTier = Math.max(0, nextTier.minPoints - safePoints);
    const amountToNextTier = pointsToNextTier * 100; // 1 point per ৳100

    const pendingPercent = Math.min(100 - earnedPercent, Math.max(0, Math.round((safePending / tierRange) * 100)));
    const totalBarPercent = Math.min(100, earnedPercent + pendingPercent);
    const willPromoteOnDelivery = (safePoints + safePending) >= nextTier.minPoints;
    const nextTierAfterDelivery = willPromoteOnDelivery ? getTierByPoints(safePoints + safePending, tiers) : null;

    return {
        currentTier,
        nextTier,
        points: safePoints,
        pendingPoints: safePending,
        pointsIntoTier,
        tierRange,
        pointsToNextTier,
        amountToNextTier,
        earnedPercent,
        pendingPercent,
        totalBarPercent,
        progressPercent: earnedPercent,
        isTopTier: false,
        willPromoteOnDelivery,
        nextTierAfterDelivery,
    };
}

/**
 * Formats user identifier into masked digits-only member ID: "VC •••• 4821".
 * Uses a deterministic FNV-1a hash of the identifier so it:
 * 1. Contains DIGITS ONLY (no letters, no look-alike characters).
 * 2. Is stable per user (never changes on refresh).
 * 3. Never exposes email, phone, or raw internal IDs.
 */
export function formatMemberId(identifier?: string | null): string {
    if (!identifier) return 'VC •••• 4821';
    let hash = 2166136261;
    for (let i = 0; i < identifier.length; i++) {
        hash ^= identifier.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    const num = Math.abs(hash % 10000);
    const digits = String(num).padStart(4, '0');
    return `VC •••• ${digits}`;
}
