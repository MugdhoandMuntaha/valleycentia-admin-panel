'use client';

import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { useAuth } from './AuthContext';
import { getWishlist, addToWishlist, removeFromWishlist } from './db/queries';
import { useCart } from './CartContext';

interface WishlistContextType {
    wishlist: string[];
    wishlistCount: number;
    isWishlisted: (productId: string) => boolean;
    toggleWishlist: (productId: string) => Promise<void>;
    loading: boolean;
}

const WishlistContext = createContext<WishlistContextType>({
    wishlist: [],
    wishlistCount: 0,
    isWishlisted: () => false,
    toggleWishlist: async () => { },
    loading: false,
});

export function WishlistProvider({ children }: { children: React.ReactNode }) {
    const { user } = useAuth();
    const { showToast } = useCart();
    const userId = user?.id ?? null;
    const [wishlist, setWishlist] = useState<string[]>([]);
    const [loading, setLoading] = useState(false);

    // Load wishlist when user logs in
    useEffect(() => {
        let active = true;
        if (!userId) {
            setWishlist([]);
            setLoading(false);
            return;
        }
        setLoading(true);
        getWishlist(userId)
            .then(ids => {
                if (active) setWishlist(ids);
            })
            .catch(() => {})
            .finally(() => {
                if (active) setLoading(false);
            });
        return () => {
            active = false;
        };
    }, [userId]);

    const isWishlisted = useCallback((productId: string) => {
        return wishlist.includes(productId);
    }, [wishlist]);

    const toggleWishlist = useCallback(async (productId: string) => {
        if (!userId) {
            showToast('Please sign in to add to wishlist', 'info');
            return;
        }

        if (wishlist.includes(productId)) {
            setWishlist(prev => prev.filter(id => id !== productId));
            await removeFromWishlist(userId, productId);
            showToast('Removed from wishlist', 'info');
        } else {
            setWishlist(prev => [...prev, productId]);
            await addToWishlist(userId, productId);
            showToast('Added to wishlist ♥', 'success');
        }
    }, [userId, wishlist, showToast]);

    return (
        <WishlistContext.Provider value={{
            wishlist,
            wishlistCount: wishlist.length,
            isWishlisted,
            toggleWishlist,
            loading,
        }}>
            {children}
        </WishlistContext.Provider>
    );
}

export function useWishlist() {
    return useContext(WishlistContext);
}
