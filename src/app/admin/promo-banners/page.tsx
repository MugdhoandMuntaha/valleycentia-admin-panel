'use client';

import React, { useEffect, useState, useMemo, useRef } from 'react';
import Image from 'next/image';
import {
    Edit2, Image as ImageIcon, Eye,
    EyeOff, X, Loader2, ExternalLink, Upload, Film, RotateCcw,
    LayoutGrid, CheckCircle2, AlertTriangle, AlertCircle, Info,
} from 'lucide-react';
import { uploadFile, uploadVideoFile, deleteUploadedMedia } from '@/lib/upload';
import {
    formatFileSize,
    validateHeroVideoUrl,
    validateVideoUploadCandidate,
    appendFirstFrameFragment,
    MAX_VIDEO_SIZE_BYTES,
    MAX_IMAGE_SIZE_BYTES,
} from '@/lib/heroSlideVideoUtils';
import {
    getAdminPromoBanners,
    updatePromoBanner,
    clearPromoBannerMedia,
    type AdminPromoBanner,
    type PromoBannerFormData,
} from '@/lib/db/adminQueries';
import { validatePromoBannerMedia, isValidBannerLink } from '@/lib/promoBannerUtils';
import { useOverlayHistory } from '@/hooks/useOverlayHistory';

const POSITION_NAMES: Record<number, { label: string; location: string; defaultCategory: string }> = {
    1: { label: 'Position 1', location: 'Top-Left', defaultCategory: 'Skincare' },
    2: { label: 'Position 2', location: 'Top-Right', defaultCategory: 'Makeup' },
    3: { label: 'Position 3', location: 'Bottom-Left', defaultCategory: 'Baby Care' },
    4: { label: 'Position 4', location: 'Bottom-Right', defaultCategory: 'Hair Care' },
};

const emptyBannerForm: PromoBannerFormData = {
    title: '',
    image_url: '',
    mobile_image_url: '',
    video_url: '',
    video_poster_url: '',
    link_url: '',
    alt_text: '',
    is_active: true,
};

function extractFilenameFromUrl(url: string): string {
    if (!url) return '';
    try {
        const clean = url.split('?')[0].split('#')[0];
        const parts = clean.split('/');
        return decodeURIComponent(parts[parts.length - 1] || url);
    } catch {
        return url;
    }
}

export default function AdminPromoBannersPage() {
    const [banners, setBanners] = useState<AdminPromoBanner[]>([]);
    const [loading, setLoading] = useState(true);
    const [pageError, setPageError] = useState('');
    const [successMessage, setSuccessMessage] = useState('');

    // Modal state
    const [modalOpen, setModalOpen] = useState(false);
    const [editingBanner, setEditingBanner] = useState<AdminPromoBanner | null>(null);
    const [form, setForm] = useState<PromoBannerFormData>(emptyBannerForm);
    const [initialSnapshot, setInitialSnapshot] = useState<string>(JSON.stringify(emptyBannerForm));
    const [saving, setSaving] = useState(false);
    const [modalError, setModalError] = useState('');
    const [mediaError, setMediaError] = useState('');
    const [linkError, setLinkError] = useState('');

    // Media upload states
    const [uploadingImage, setUploadingImage] = useState(false);
    const [uploadingMobileImage, setUploadingMobileImage] = useState(false);
    const [uploadingPosterImage, setUploadingPosterImage] = useState(false);
    const [uploadingVideo, setUploadingVideo] = useState(false);
    const [videoUploadProgress, setVideoUploadProgress] = useState(0);
    const [videoUploadError, setVideoUploadError] = useState('');
    const [lastFailedVideoFile, setLastFailedVideoFile] = useState<File | null>(null);
    const [videoMeta, setVideoMeta] = useState<{ name: string; size: number | null } | null>(null);
    const [confirmRemoveVideo, setConfirmRemoveVideo] = useState(false);
    const [confirmDiscardModal, setConfirmDiscardModal] = useState(false);
    const [confirmAllInactive, setConfirmAllInactive] = useState(false);

    // Track uncommitted session uploads so we can delete them if user cancels
    const sessionUploadedUrlsRef = useRef<Set<string>>(new Set());
    const videoAbortRef = useRef<AbortController | null>(null);
    const desktopFileInputRef = useRef<HTMLInputElement | null>(null);
    const mobileFileInputRef = useRef<HTMLInputElement | null>(null);
    const videoFileInputRef = useRef<HTMLInputElement | null>(null);
    const posterFileInputRef = useRef<HTMLInputElement | null>(null);

    const isDirty = useMemo(() => {
        if (!modalOpen) return false;
        return JSON.stringify(form) !== initialSnapshot;
    }, [modalOpen, form, initialSnapshot]);

    // Unsaved changes warning
    useEffect(() => {
        if (!isDirty) return;
        const handleBeforeUnload = (e: BeforeUnloadEvent) => {
            e.preventDefault();
            e.returnValue = '';
        };
        window.addEventListener('beforeunload', handleBeforeUnload);
        return () => window.removeEventListener('beforeunload', handleBeforeUnload);
    }, [isDirty]);

    const loadBanners = async () => {
        try {
            setLoading(true);
            setPageError('');
            const data = await getAdminPromoBanners();
            setBanners(data);
        } catch (err: unknown) {
            setPageError(err instanceof Error ? err.message : 'Failed to load promo banners');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        loadBanners();
    }, []);

    // Discard session uploads on cancel
    async function discardSessionUploadsAndClose() {
        if (videoAbortRef.current) {
            videoAbortRef.current.abort();
            videoAbortRef.current = null;
        }
        const urls = Array.from(sessionUploadedUrlsRef.current);
        sessionUploadedUrlsRef.current.clear();
        for (const u of urls) {
            await deleteUploadedMedia(u);
        }
        setConfirmDiscardModal(false);
        setConfirmRemoveVideo(false);
        setModalOpen(false);
        setEditingBanner(null);
    }

    function requestCloseModal() {
        if (saving) return;
        if (isDirty) {
            setConfirmDiscardModal(true);
            return;
        }
        discardSessionUploadsAndClose();
    }

    // Overlay history integration for mobile back-button safety
    useOverlayHistory({
        overlayId: 'admin-promo-banner-form-modal',
        isOpen: modalOpen,
        onClose: requestCloseModal,
    });

    const openEditModal = (banner: AdminPromoBanner) => {
        sessionUploadedUrlsRef.current.clear();
        setEditingBanner(banner);
        const initialData: PromoBannerFormData = {
            position: banner.position,
            title: banner.title || '',
            image_url: banner.image_url || '',
            mobile_image_url: banner.mobile_image_url || '',
            video_url: banner.video_url || '',
            video_poster_url: banner.video_poster_url || '',
            link_url: banner.link_url || '',
            alt_text: banner.alt_text || '',
            is_active: banner.is_active !== undefined ? banner.is_active : true,
        };
        setForm(initialData);
        setInitialSnapshot(JSON.stringify(initialData));
        setModalError('');
        setMediaError('');
        setLinkError('');
        setVideoUploadError('');
        setLastFailedVideoFile(null);
        setConfirmRemoveVideo(false);
        setConfirmDiscardModal(false);
        setConfirmAllInactive(false);

        if (banner.video_url) {
            setVideoMeta({
                name: extractFilenameFromUrl(banner.video_url),
                size: null,
            });
        } else {
            setVideoMeta(null);
        }

        setModalOpen(true);
    };

    // Live validation for media rule & links
    const handleFieldChange = (field: keyof PromoBannerFormData, value: any) => {
        const next = { ...form, [field]: value };
        setForm(next);
        const hasMedia = Boolean(
            (next.image_url && String(next.image_url).trim()) ||
            (next.mobile_image_url && String(next.mobile_image_url).trim()) ||
            (next.video_url && String(next.video_url).trim())
        );
        if (hasMedia) {
            setMediaError('');
        }
        if (field === 'link_url') {
            if (!isValidBannerLink(value)) {
                setLinkError('Link must start with / or https:// (no javascript: or data: links).');
            } else {
                setLinkError('');
            }
        }
    };

    // Upload Handlers
    const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>, isMobile = false) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const setUploading = isMobile ? setUploadingMobileImage : setUploadingImage;
        try {
            setUploading(true);
            setModalError('');
            const url = await uploadFile(file);
            sessionUploadedUrlsRef.current.add(url);
            handleFieldChange(isMobile ? 'mobile_image_url' : 'image_url', url);
        } catch (err: unknown) {
            setModalError(err instanceof Error ? err.message : 'Failed to upload image');
        } finally {
            setUploading(false);
            if (e.target) e.target.value = '';
        }
    };

    const handlePosterUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
            setUploadingPosterImage(true);
            setModalError('');
            const url = await uploadFile(file);
            sessionUploadedUrlsRef.current.add(url);
            handleFieldChange('video_poster_url', url);
        } catch (err: unknown) {
            setModalError(err instanceof Error ? err.message : 'Failed to upload poster image');
        } finally {
            setUploadingPosterImage(false);
            if (e.target) e.target.value = '';
        }
    };

    const startVideoUpload = async (file: File) => {
        const precheck = validateVideoUploadCandidate(file);
        if (!precheck.valid) {
            setVideoUploadError(precheck.error || 'Invalid video file');
            setLastFailedVideoFile(null);
            return;
        }

        setUploadingVideo(true);
        setVideoUploadProgress(1);
        setVideoUploadError('');
        setLastFailedVideoFile(null);

        const abortCtrl = new AbortController();
        videoAbortRef.current = abortCtrl;

        try {
            const uploaded = await uploadVideoFile(file, {
                signal: abortCtrl.signal,
                onProgress: (pct) => setVideoUploadProgress(pct),
            });
            sessionUploadedUrlsRef.current.add(uploaded.url);
            handleFieldChange('video_url', uploaded.url);
            setVideoMeta({ name: uploaded.name, size: uploaded.size });
            setVideoUploadProgress(100);
        } catch (err: unknown) {
            if (abortCtrl.signal.aborted) {
                setVideoUploadError('Upload cancelled');
            } else {
                setVideoUploadError(err instanceof Error ? err.message : 'Video upload failed');
                setLastFailedVideoFile(file);
            }
        } finally {
            setUploadingVideo(false);
            videoAbortRef.current = null;
        }
    };

    const handleVideoFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        startVideoUpload(file);
        if (e.target) e.target.value = '';
    };

    const cancelVideoUpload = () => {
        if (videoAbortRef.current) {
            videoAbortRef.current.abort();
            videoAbortRef.current = null;
        }
        setUploadingVideo(false);
        setVideoUploadProgress(0);
        setVideoUploadError('Upload cancelled');
    };

    const handleRemoveVideo = () => {
        handleFieldChange('video_url', '');
        setVideoMeta(null);
        setConfirmRemoveVideo(false);
    };

    // Form Save
    const handleSave = async (forceInactiveConfirm = false) => {
        if (!editingBanner) return;

        // Validation
        if (!form.title.trim()) {
            setModalError('Title is required.');
            return;
        }

        if (form.link_url && !isValidBannerLink(form.link_url)) {
            setLinkError('Link must start with / or https:// (no javascript: or data: links).');
            return;
        }

        const mediaCheck = validatePromoBannerMedia({
            image_url: form.image_url,
            mobile_image_url: form.mobile_image_url,
            video_url: form.video_url,
            video_poster_url: form.video_poster_url,
        });
        if (!mediaCheck.valid) {
            setMediaError(mediaCheck.error || 'Add an image or a video.');
            return;
        }

        // Check if all 4 banners would become inactive
        if (!form.is_active && !forceInactiveConfirm) {
            const otherActiveCount = banners.filter(b => b.position !== editingBanner.position && b.is_active).length;
            if (otherActiveCount === 0) {
                setConfirmAllInactive(true);
                return;
            }
        }

        try {
            setSaving(true);
            setModalError('');

            const res = await updatePromoBanner(editingBanner.position, {
                title: form.title,
                image_url: form.image_url,
                mobile_image_url: form.mobile_image_url,
                video_url: form.video_url,
                video_poster_url: form.video_poster_url,
                link_url: form.link_url,
                alt_text: form.alt_text || form.title,
                is_active: form.is_active,
            });

            if (res.error) {
                setModalError(res.error);
                return;
            }

            // Save succeeded: Clear tracked session URLs so they aren't deleted
            sessionUploadedUrlsRef.current.clear();
            setModalOpen(false);
            setConfirmAllInactive(false);
            setEditingBanner(null);
            setSuccessMessage(`Position ${editingBanner.position} (${form.title.trim() || editingBanner.title}) updated successfully.`);
            setTimeout(() => setSuccessMessage(''), 4500);

            // Reload banners
            await loadBanners();
        } catch (err: unknown) {
            setModalError(err instanceof Error ? err.message : 'Failed to save banner');
        } finally {
            setSaving(false);
        }
    };

    // Quick toggle active state from grid card
    const handleQuickToggleActive = async (banner: AdminPromoBanner) => {
        const nextActive = !banner.is_active;
        if (!nextActive) {
            const otherActive = banners.filter(b => b.position !== banner.position && b.is_active).length;
            if (otherActive === 0) {
                if (!confirm('Disabling this banner will make all 4 promotional banners inactive. The home page grid will cleanly collapse. Do you want to continue?')) {
                    return;
                }
            }
        }

        try {
            const res = await updatePromoBanner(banner.position, {
                title: banner.title,
                image_url: banner.image_url,
                mobile_image_url: banner.mobile_image_url,
                video_url: banner.video_url,
                video_poster_url: banner.video_poster_url,
                link_url: banner.link_url,
                alt_text: banner.alt_text,
                is_active: nextActive,
            });

            if (res.error) {
                setPageError(res.error);
            } else {
                setSuccessMessage(`Position ${banner.position} is now ${nextActive ? 'active' : 'inactive'}.`);
                setTimeout(() => setSuccessMessage(''), 3000);
                await loadBanners();
            }
        } catch (err: unknown) {
            setPageError(err instanceof Error ? err.message : 'Failed to toggle banner status');
        }
    };

    const activeCount = banners.filter(b => b.is_active).length;
    const videoCount = banners.filter(b => Boolean(b.video_url)).length;

    return (
        <div style={{ maxWidth: 1200, margin: '0 auto', paddingBottom: 60 }}>
            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 24, flexWrap: 'wrap', gap: 16 }}>
                <div>
                    <h1 style={{ fontSize: 24, fontWeight: 700, margin: 0, display: 'flex', alignItems: 'center', gap: 10 }}>
                        <LayoutGrid size={24} style={{ color: 'var(--color-accent)' }} />
                        Promo Banners (2x2 Grid)
                    </h1>
                    <p style={{ margin: '6px 0 0', color: 'var(--color-text-muted)', fontSize: 14 }}>
                        Manage the 4 promotional banners displayed on the home page above the brand cards. Supports images, videos, or both.
                    </p>
                </div>
            </div>

            {/* Quick Stats Bar */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 16, marginBottom: 24 }}>
                <div style={{ background: 'var(--color-bg-secondary)', padding: '16px 20px', borderRadius: 12, border: '1px solid var(--color-border)' }}>
                    <div style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>Total Positions</div>
                    <div style={{ fontSize: 24, fontWeight: 700, marginTop: 4 }}>4 Banners</div>
                </div>
                <div style={{ background: 'var(--color-bg-secondary)', padding: '16px 20px', borderRadius: 12, border: '1px solid var(--color-border)' }}>
                    <div style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>Active on Home Page</div>
                    <div style={{ fontSize: 24, fontWeight: 700, marginTop: 4, color: activeCount > 0 ? 'var(--color-success, #22c55e)' : 'var(--color-text-muted)' }}>
                        {activeCount} of 4 Active
                    </div>
                </div>
                <div style={{ background: 'var(--color-bg-secondary)', padding: '16px 20px', borderRadius: 12, border: '1px solid var(--color-border)' }}>
                    <div style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>Video Banners</div>
                    <div style={{ fontSize: 24, fontWeight: 700, marginTop: 4, color: videoCount > 0 ? 'var(--color-accent)' : 'var(--color-text-muted)' }}>
                        {videoCount} Video{videoCount === 1 ? '' : 's'}
                    </div>
                </div>
            </div>

            {/* Notifications */}
            {pageError && (
                <div style={{ padding: '12px 16px', background: 'rgba(239, 68, 68, 0.1)', border: '1px solid #ef4444', borderRadius: 8, color: '#ef4444', marginBottom: 20, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <AlertCircle size={18} />
                    <span>{pageError}</span>
                </div>
            )}
            {successMessage && (
                <div style={{ padding: '12px 16px', background: 'rgba(34, 197, 94, 0.1)', border: '1px solid #22c55e', borderRadius: 8, color: '#22c55e', marginBottom: 20, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <CheckCircle2 size={18} />
                    <span>{successMessage}</span>
                </div>
            )}

            {/* 2x2 Grid Mirroring Storefront Layout */}
            {loading ? (
                <div style={{ textAlign: 'center', padding: '60px 0', color: 'var(--color-text-muted)' }}>
                    <Loader2 size={32} className="animate-spin" style={{ margin: '0 auto 12px' }} />
                    <p>Loading promo banners...</p>
                </div>
            ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 20 }}>
                    {[1, 2, 3, 4].map(pos => {
                        const banner = banners.find(b => b.position === pos) || {
                            id: `pos-${pos}`,
                            position: pos,
                            title: POSITION_NAMES[pos].label,
                            image_url: null,
                            mobile_image_url: null,
                            video_url: null,
                            video_poster_url: null,
                            link_url: null,
                            alt_text: '',
                            is_active: false,
                            created_at: new Date().toISOString(),
                            updated_at: new Date().toISOString(),
                        };
                        const posMeta = POSITION_NAMES[pos];
                        const hasVideo = Boolean(banner.video_url);
                        const hasImage = Boolean(banner.image_url);

                        return (
                            <div
                                key={pos}
                                style={{
                                    background: 'var(--color-bg-secondary)',
                                    borderRadius: 16,
                                    border: '1px solid var(--color-border)',
                                    overflow: 'hidden',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    boxShadow: '0 4px 12px rgba(0,0,0,0.04)',
                                }}
                            >
                                {/* Position & Status Header */}
                                <div style={{ padding: '12px 16px', background: 'var(--color-bg-tertiary, rgba(0,0,0,0.02))', borderBottom: '1px solid var(--color-border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                        <span style={{ fontWeight: 700, fontSize: 13, background: 'var(--color-border)', padding: '2px 8px', borderRadius: 6 }}>
                                            {posMeta.label}
                                        </span>
                                        <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                                            {posMeta.location}
                                        </span>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => handleQuickToggleActive(banner as AdminPromoBanner)}
                                        style={{
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: 6,
                                            padding: '4px 10px',
                                            borderRadius: 20,
                                            fontSize: 12,
                                            fontWeight: 600,
                                            border: 'none',
                                            cursor: 'pointer',
                                            background: banner.is_active ? 'rgba(34, 197, 94, 0.15)' : 'rgba(100, 116, 139, 0.15)',
                                            color: banner.is_active ? '#16a34a' : '#64748b',
                                            transition: 'all 0.2s',
                                        }}
                                        title={banner.is_active ? 'Click to deactivate' : 'Click to activate'}
                                    >
                                        {banner.is_active ? <Eye size={13} /> : <EyeOff size={13} />}
                                        {banner.is_active ? 'Active' : 'Inactive'}
                                    </button>
                                </div>

                                {/* Banner Visual Preview (Desktop Aspect Ratio 16/3.825 = 4.183:1) */}
                                <div
                                    style={{
                                        position: 'relative',
                                        width: '100%',
                                        aspectRatio: '16 / 3.825',
                                        background: '#0f172a',
                                        overflow: 'hidden',
                                    }}
                                >
                                    {hasVideo ? (
                                        <video
                                            src={banner.video_url || undefined}
                                            poster={banner.video_poster_url || banner.image_url || undefined}
                                            muted
                                            autoPlay
                                            loop
                                            playsInline
                                            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                        />
                                    ) : hasImage ? (
                                        <img
                                            src={banner.image_url!}
                                            alt={banner.alt_text || banner.title}
                                            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                        />
                                    ) : (
                                        <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8', fontSize: 13 }}>
                                            No Media Assigned
                                        </div>
                                    )}

                                    {/* Media Type Badge on preview */}
                                    <div style={{ position: 'absolute', bottom: 8, right: 8, background: 'rgba(0,0,0,0.7)', backdropFilter: 'blur(4px)', color: '#fff', fontSize: 11, padding: '2px 8px', borderRadius: 4, display: 'flex', alignItems: 'center', gap: 4 }}>
                                        {hasVideo ? <Film size={12} /> : <ImageIcon size={12} />}
                                        {hasVideo && hasImage ? 'Video + Image' : hasVideo ? 'Video Only' : 'Image Only'}
                                    </div>
                                </div>

                                {/* Content Details & Edit Action */}
                                <div style={{ padding: 16, flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 12 }}>
                                    <div>
                                        <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--color-text)' }}>
                                            {banner.title}
                                        </div>
                                        <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 4, display: 'flex', alignItems: 'center', gap: 4 }}>
                                            <ExternalLink size={12} />
                                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                {banner.link_url || 'No link assigned (non-clickable)'}
                                            </span>
                                        </div>
                                    </div>

                                    <button
                                        type="button"
                                        onClick={() => openEditModal(banner as AdminPromoBanner)}
                                        style={{
                                            width: '100%',
                                            padding: '10px 16px',
                                            background: 'var(--color-accent)',
                                            color: 'var(--color-accent-contrast)',
                                            border: 'none',
                                            borderRadius: 8,
                                            fontSize: 13,
                                            fontWeight: 600,
                                            cursor: 'pointer',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            gap: 8,
                                            transition: 'opacity 0.2s',
                                        }}
                                    >
                                        <Edit2 size={15} />
                                        Edit Banner {pos}
                                    </button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {/* ========================================================================= */}
            {/* EDIT BANNER MODAL / DRAWER                                                */}
            {/* ========================================================================= */}
            {modalOpen && editingBanner && (
                <div
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="promo-banner-modal-title"
                    style={{
                        position: 'fixed',
                        inset: 0,
                        zIndex: 9999,
                        background: 'rgba(0, 0, 0, 0.65)',
                        backdropFilter: 'blur(4px)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: 16,
                        overflowY: 'auto',
                    }}
                >
                    <div
                        style={{
                            background: 'var(--color-bg)',
                            borderRadius: 16,
                            border: '1px solid var(--color-border)',
                            width: '100%',
                            maxWidth: 720,
                            maxHeight: '92vh',
                            display: 'flex',
                            flexDirection: 'column',
                            boxShadow: '0 20px 40px rgba(0,0,0,0.3)',
                            overflow: 'hidden',
                        }}
                    >
                        {/* Modal Header */}
                        <div style={{ padding: '16px 24px', borderBottom: '1px solid var(--color-border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                            <div>
                                <h2 id="promo-banner-modal-title" style={{ fontSize: 18, fontWeight: 700, margin: 0 }}>
                                    Edit Banner {editingBanner.position} — {POSITION_NAMES[editingBanner.position]?.location}
                                </h2>
                                <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--color-text-muted)' }}>
                                    {POSITION_NAMES[editingBanner.position]?.defaultCategory} category placement
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={requestCloseModal}
                                aria-label="Close modal"
                                style={{
                                    background: 'transparent',
                                    border: 'none',
                                    color: 'var(--color-text-muted)',
                                    cursor: 'pointer',
                                    padding: 6,
                                    borderRadius: 6,
                                }}
                            >
                                <X size={20} />
                            </button>
                        </div>

                        {/* Modal Body */}
                        <div style={{ padding: '20px 24px', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 20 }}>
                            {/* Error notices */}
                            {modalError && (
                                <div role="alert" aria-live="assertive" style={{ padding: '10px 14px', background: 'rgba(239, 68, 68, 0.1)', border: '1px solid #ef4444', borderRadius: 8, color: '#ef4444', fontSize: 13, display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <AlertCircle size={16} />
                                    <span>{modalError}</span>
                                </div>
                            )}
                            {mediaError && (
                                <div role="alert" aria-live="assertive" style={{ padding: '10px 14px', background: 'rgba(245, 158, 11, 0.1)', border: '1px solid #f59e0b', borderRadius: 8, color: '#f59e0b', fontSize: 13, display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <AlertTriangle size={16} />
                                    <span>{mediaError}</span>
                                </div>
                            )}

                            {/* Helper Recommendation Callout */}
                            <div style={{ padding: '12px 16px', background: 'rgba(59, 130, 246, 0.08)', border: '1px solid rgba(59, 130, 246, 0.25)', borderRadius: 10, fontSize: 12.5, color: 'var(--color-text)', display: 'flex', gap: 10 }}>
                                <Info size={18} style={{ color: '#3b82f6', flexShrink: 0, marginTop: 1 }} />
                                <div>
                                    <strong>Media Guidance:</strong> Add an image, a video, or both. Videos play muted and loop. Recommended image size: about <strong>1600x380</strong> (ratio about <strong>4.2:1</strong>). Video: MP4 (H.264), under <strong>20 MB</strong>, 5 to 15 seconds.
                                </div>
                            </div>

                            {/* Internal Title */}
                            <div>
                                <label htmlFor="promo-title" style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
                                    Internal Title <span style={{ color: '#ef4444' }}>*</span>
                                </label>
                                <input
                                    id="promo-title"
                                    type="text"
                                    value={form.title}
                                    onChange={(e) => handleFieldChange('title', e.target.value)}
                                    placeholder="e.g. Your Glow Essentials"
                                    style={{
                                        width: '100%',
                                        padding: '9px 12px',
                                        borderRadius: 8,
                                        border: '1px solid var(--color-border)',
                                        background: 'var(--color-bg)',
                                        color: 'var(--color-text)',
                                        fontSize: 14,
                                        boxSizing: 'border-box',
                                    }}
                                />
                            </div>

                            {/* Desktop Image */}
                            <div>
                                <label htmlFor="promo-desktop-image" style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
                                    Banner Image (Desktop)
                                </label>
                                <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                                    <input
                                        id="promo-desktop-image"
                                        type="text"
                                        value={form.image_url || ''}
                                        onChange={(e) => handleFieldChange('image_url', e.target.value)}
                                        placeholder="https://... or /ads/..."
                                        style={{
                                            flex: 1,
                                            padding: '9px 12px',
                                            borderRadius: 8,
                                            border: '1px solid var(--color-border)',
                                            background: 'var(--color-bg)',
                                            color: 'var(--color-text)',
                                            fontSize: 13,
                                        }}
                                    />
                                    <button
                                        type="button"
                                        disabled={uploadingImage}
                                        onClick={() => desktopFileInputRef.current?.click()}
                                        style={{
                                            padding: '9px 14px',
                                            background: 'var(--color-bg-secondary)',
                                            border: '1px solid var(--color-border)',
                                            borderRadius: 8,
                                            fontSize: 13,
                                            fontWeight: 600,
                                            cursor: 'pointer',
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: 6,
                                        }}
                                    >
                                        {uploadingImage ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />}
                                        Upload
                                    </button>
                                    <input
                                        ref={desktopFileInputRef}
                                        type="file"
                                        accept="image/png,image/jpeg,image/webp"
                                        onChange={(e) => handleImageUpload(e, false)}
                                        style={{ display: 'none' }}
                                    />
                                </div>
                                {form.image_url && (
                                    <div style={{ position: 'relative', width: '100%', height: 90, borderRadius: 8, overflow: 'hidden', border: '1px solid var(--color-border)' }}>
                                        <img src={form.image_url} alt="Desktop Preview" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                    </div>
                                )}
                            </div>

                            {/* Mobile Image (Optional) */}
                            <div>
                                <label htmlFor="promo-mobile-image" style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
                                    Mobile Image (Optional)
                                </label>
                                <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                                    <input
                                        id="promo-mobile-image"
                                        type="text"
                                        value={form.mobile_image_url || ''}
                                        onChange={(e) => handleFieldChange('mobile_image_url', e.target.value)}
                                        placeholder="Optional separate mobile crop"
                                        style={{
                                            flex: 1,
                                            padding: '9px 12px',
                                            borderRadius: 8,
                                            border: '1px solid var(--color-border)',
                                            background: 'var(--color-bg)',
                                            color: 'var(--color-text)',
                                            fontSize: 13,
                                        }}
                                    />
                                    <button
                                        type="button"
                                        disabled={uploadingMobileImage}
                                        onClick={() => mobileFileInputRef.current?.click()}
                                        style={{
                                            padding: '9px 14px',
                                            background: 'var(--color-bg-secondary)',
                                            border: '1px solid var(--color-border)',
                                            borderRadius: 8,
                                            fontSize: 13,
                                            fontWeight: 600,
                                            cursor: 'pointer',
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: 6,
                                        }}
                                    >
                                        {uploadingMobileImage ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />}
                                        Upload
                                    </button>
                                    <input
                                        ref={mobileFileInputRef}
                                        type="file"
                                        accept="image/png,image/jpeg,image/webp"
                                        onChange={(e) => handleImageUpload(e, true)}
                                        style={{ display: 'none' }}
                                    />
                                </div>
                                {form.mobile_image_url && (
                                    <div style={{ position: 'relative', width: 140, height: 75, borderRadius: 8, overflow: 'hidden', border: '1px solid var(--color-border)' }}>
                                        <img src={form.mobile_image_url} alt="Mobile Preview" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                    </div>
                                )}
                            </div>

                            {/* Video (Optional) */}
                            <div style={{ borderTop: '1px solid var(--color-border)', paddingTop: 16 }}>
                                <label htmlFor="promo-video-url" style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
                                    Video (Optional — MP4/WebM under 20 MB)
                                </label>
                                <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                                    <input
                                        id="promo-video-url"
                                        type="text"
                                        value={form.video_url || ''}
                                        onChange={(e) => {
                                            handleFieldChange('video_url', e.target.value);
                                            if (e.target.value) {
                                                setVideoMeta({ name: extractFilenameFromUrl(e.target.value), size: null });
                                            } else {
                                                setVideoMeta(null);
                                            }
                                        }}
                                        placeholder="/uploads/... or https://..."
                                        style={{
                                            flex: 1,
                                            padding: '9px 12px',
                                            borderRadius: 8,
                                            border: '1px solid var(--color-border)',
                                            background: 'var(--color-bg)',
                                            color: 'var(--color-text)',
                                            fontSize: 13,
                                        }}
                                    />
                                    <button
                                        type="button"
                                        disabled={uploadingVideo}
                                        onClick={() => videoFileInputRef.current?.click()}
                                        style={{
                                            padding: '9px 14px',
                                            background: 'var(--color-bg-secondary)',
                                            border: '1px solid var(--color-border)',
                                            borderRadius: 8,
                                            fontSize: 13,
                                            fontWeight: 600,
                                            cursor: 'pointer',
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: 6,
                                        }}
                                    >
                                        {uploadingVideo ? <Loader2 size={15} className="animate-spin" /> : <Film size={15} />}
                                        Upload Video
                                    </button>
                                    <input
                                        ref={videoFileInputRef}
                                        type="file"
                                        accept="video/mp4,video/webm"
                                        onChange={handleVideoFileSelect}
                                        style={{ display: 'none' }}
                                    />
                                </div>

                                {/* Video Upload Progress Bar */}
                                {uploadingVideo && (
                                    <div style={{ marginTop: 8, padding: 12, background: 'var(--color-bg-secondary)', borderRadius: 8, border: '1px solid var(--color-border)' }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 6 }}>
                                            <span>Uploading video... {videoUploadProgress}%</span>
                                            <button
                                                type="button"
                                                onClick={cancelVideoUpload}
                                                style={{ background: 'none', border: 'none', color: '#ef4444', fontSize: 12, cursor: 'pointer', fontWeight: 600 }}
                                            >
                                                Cancel
                                            </button>
                                        </div>
                                        <div style={{ height: 6, width: '100%', background: 'var(--color-border)', borderRadius: 3, overflow: 'hidden' }}>
                                            <div style={{ width: `${videoUploadProgress}%`, height: '100%', background: 'var(--color-accent)', transition: 'width 0.2s' }} />
                                        </div>
                                    </div>
                                )}

                                {/* Video Upload Error with Retry */}
                                {videoUploadError && (
                                    <div style={{ marginTop: 8, padding: '8px 12px', background: 'rgba(239, 68, 68, 0.1)', border: '1px solid #ef4444', borderRadius: 6, fontSize: 12.5, color: '#ef4444', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                                        <span>{videoUploadError}</span>
                                        {lastFailedVideoFile && (
                                            <button
                                                type="button"
                                                onClick={() => startVideoUpload(lastFailedVideoFile)}
                                                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: '#ef4444', color: '#fff', border: 'none', padding: '3px 8px', borderRadius: 4, cursor: 'pointer', fontSize: 11.5 }}
                                            >
                                                <RotateCcw size={12} /> Retry
                                            </button>
                                        )}
                                    </div>
                                )}

                                {/* Video Preview & Remove Button */}
                                {form.video_url && !uploadingVideo && (
                                    <div style={{ marginTop: 10, padding: 12, background: 'var(--color-bg-secondary)', borderRadius: 8, border: '1px solid var(--color-border)' }}>
                                        <div style={{ position: 'relative', width: '100%', height: 120, borderRadius: 6, overflow: 'hidden', background: '#000', marginBottom: 8 }}>
                                            <video
                                                src={form.video_url}
                                                poster={form.video_poster_url || form.image_url || undefined}
                                                muted
                                                autoPlay
                                                loop
                                                playsInline
                                                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                            />
                                        </div>
                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12 }}>
                                            <span style={{ color: 'var(--color-text-muted)' }}>
                                                {videoMeta?.name || extractFilenameFromUrl(form.video_url)}
                                            </span>
                                            {confirmRemoveVideo ? (
                                                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                                                    <span style={{ color: '#ef4444', fontSize: 11.5 }}>Remove video?</span>
                                                    <button
                                                        type="button"
                                                        onClick={handleRemoveVideo}
                                                        style={{ background: '#ef4444', color: '#fff', border: 'none', padding: '3px 8px', borderRadius: 4, cursor: 'pointer', fontSize: 11.5 }}
                                                    >
                                                        Yes
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => setConfirmRemoveVideo(false)}
                                                        style={{ background: 'var(--color-border)', border: 'none', padding: '3px 8px', borderRadius: 4, cursor: 'pointer', fontSize: 11.5 }}
                                                    >
                                                        No
                                                    </button>
                                                </div>
                                            ) : (
                                                <button
                                                    type="button"
                                                    onClick={() => setConfirmRemoveVideo(true)}
                                                    style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', fontWeight: 600, fontSize: 12 }}
                                                >
                                                    Remove Video
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                )}
                            </div>

                            {/* Video Poster Image (Optional) */}
                            {form.video_url && (
                                <div>
                                    <label htmlFor="promo-video-poster" style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
                                        Video Poster Image (Optional — defaults to desktop image or first frame)
                                    </label>
                                    <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                                        <input
                                            id="promo-video-poster"
                                            type="text"
                                            value={form.video_poster_url || ''}
                                            onChange={(e) => handleFieldChange('video_poster_url', e.target.value)}
                                            placeholder="Optional custom poster image"
                                            style={{
                                                flex: 1,
                                                padding: '9px 12px',
                                                borderRadius: 8,
                                                border: '1px solid var(--color-border)',
                                                background: 'var(--color-bg)',
                                                color: 'var(--color-text)',
                                                fontSize: 13,
                                            }}
                                        />
                                        <button
                                            type="button"
                                            disabled={uploadingPosterImage}
                                            onClick={() => posterFileInputRef.current?.click()}
                                            style={{
                                                padding: '9px 14px',
                                                background: 'var(--color-bg-secondary)',
                                                border: '1px solid var(--color-border)',
                                                borderRadius: 8,
                                                fontSize: 13,
                                                fontWeight: 600,
                                                cursor: 'pointer',
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: 6,
                                            }}
                                        >
                                            {uploadingPosterImage ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />}
                                            Upload
                                        </button>
                                        <input
                                            ref={posterFileInputRef}
                                            type="file"
                                            accept="image/png,image/jpeg,image/webp"
                                            onChange={handlePosterUpload}
                                            style={{ display: 'none' }}
                                        />
                                    </div>
                                </div>
                            )}

                            {/* Link URL & Alt Text */}
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 16 }}>
                                <div>
                                    <label htmlFor="promo-link-url" style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
                                        Link URL (Relative or https://)
                                    </label>
                                    <input
                                        id="promo-link-url"
                                        type="text"
                                        value={form.link_url || ''}
                                        onChange={(e) => handleFieldChange('link_url', e.target.value)}
                                        placeholder="e.g. /shop?category=skincare"
                                        style={{
                                            width: '100%',
                                            padding: '9px 12px',
                                            borderRadius: 8,
                                            border: linkError ? '1px solid #ef4444' : '1px solid var(--color-border)',
                                            background: 'var(--color-bg)',
                                            color: 'var(--color-text)',
                                            fontSize: 13,
                                            boxSizing: 'border-box',
                                        }}
                                    />
                                    {linkError && (
                                        <p style={{ margin: '4px 0 0', color: '#ef4444', fontSize: 11.5 }}>{linkError}</p>
                                    )}
                                </div>

                                <div>
                                    <label htmlFor="promo-alt-text" style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
                                        Accessible Alt Text
                                    </label>
                                    <input
                                        id="promo-alt-text"
                                        type="text"
                                        value={form.alt_text || ''}
                                        onChange={(e) => handleFieldChange('alt_text', e.target.value)}
                                        placeholder="Descriptive text for screen readers"
                                        style={{
                                            width: '100%',
                                            padding: '9px 12px',
                                            borderRadius: 8,
                                            border: '1px solid var(--color-border)',
                                            background: 'var(--color-bg)',
                                            color: 'var(--color-text)',
                                            fontSize: 13,
                                            boxSizing: 'border-box',
                                        }}
                                    />
                                </div>
                            </div>

                            {/* Active Toggle */}
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', background: 'var(--color-bg-secondary)', borderRadius: 10, border: '1px solid var(--color-border)' }}>
                                <div>
                                    <div style={{ fontSize: 14, fontWeight: 600 }}>Active Status</div>
                                    <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                                        When active, this banner appears in Position {editingBanner.position} on the home page.
                                    </div>
                                </div>
                                <label style={{ position: 'relative', display: 'inline-block', width: 44, height: 24, cursor: 'pointer' }}>
                                    <input
                                        type="checkbox"
                                        checked={Boolean(form.is_active)}
                                        onChange={(e) => handleFieldChange('is_active', e.target.checked)}
                                        style={{ opacity: 0, width: 0, height: 0 }}
                                    />
                                    <span
                                        style={{
                                            position: 'absolute',
                                            inset: 0,
                                            background: form.is_active ? 'var(--color-accent)' : 'var(--color-border)',
                                            borderRadius: 24,
                                            transition: '0.2s',
                                        }}
                                    >
                                        <span
                                            style={{
                                                position: 'absolute',
                                                left: form.is_active ? 22 : 2,
                                                top: 2,
                                                width: 20,
                                                height: 20,
                                                background: '#fff',
                                                borderRadius: '50%',
                                                transition: '0.2s',
                                                boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                                            }}
                                        />
                                    </span>
                                </label>
                            </div>

                            {/* All Inactive Confirmation Warning */}
                            {confirmAllInactive && (
                                <div style={{ padding: '12px 16px', background: 'rgba(239, 68, 68, 0.12)', border: '1.5px solid #ef4444', borderRadius: 8, color: '#ef4444', fontSize: 13 }}>
                                    <p style={{ margin: '0 0 8px', fontWeight: 600 }}>Warning: Disabling all 4 promo banners</p>
                                    <p style={{ margin: '0 0 10px', fontSize: 12.5 }}>
                                        If all 4 banners are inactive, the promotional grid section on the home page will cleanly collapse so no blank hole or broken space is displayed. Are you sure you want to proceed?
                                    </p>
                                    <div style={{ display: 'flex', gap: 8 }}>
                                        <button
                                            type="button"
                                            onClick={() => handleSave(true)}
                                            style={{ padding: '6px 14px', background: '#ef4444', color: '#fff', border: 'none', borderRadius: 6, fontWeight: 600, fontSize: 12, cursor: 'pointer' }}
                                        >
                                            Confirm & Save Inactive
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setConfirmAllInactive(false)}
                                            style={{ padding: '6px 14px', background: 'var(--color-border)', border: 'none', borderRadius: 6, fontSize: 12, cursor: 'pointer' }}
                                        >
                                            Cancel
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Modal Footer */}
                        <div style={{ padding: '16px 24px', borderTop: '1px solid var(--color-border)', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 12 }}>
                            <button
                                type="button"
                                onClick={requestCloseModal}
                                disabled={saving}
                                style={{
                                    padding: '9px 18px',
                                    background: 'transparent',
                                    border: '1px solid var(--color-border)',
                                    borderRadius: 8,
                                    fontSize: 13,
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                }}
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={() => handleSave(false)}
                                disabled={saving || Boolean(linkError) || Boolean(mediaError)}
                                style={{
                                    padding: '9px 22px',
                                    background: 'var(--color-accent)',
                                    color: 'var(--color-accent-contrast)',
                                    border: 'none',
                                    borderRadius: 8,
                                    fontSize: 13,
                                    fontWeight: 600,
                                    cursor: saving ? 'not-allowed' : 'pointer',
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 8,
                                    opacity: (saving || Boolean(linkError) || Boolean(mediaError)) ? 0.7 : 1,
                                }}
                            >
                                {saving ? <Loader2 size={16} className="animate-spin" /> : null}
                                Save Changes
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Discard Confirmation Dialog */}
            {confirmDiscardModal && (
                <div
                    role="alertdialog"
                    aria-modal="true"
                    aria-labelledby="discard-title"
                    style={{
                        position: 'fixed',
                        inset: 0,
                        zIndex: 10000,
                        background: 'rgba(0,0,0,0.7)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: 16,
                    }}
                >
                    <div style={{ background: 'var(--color-bg)', padding: 24, borderRadius: 14, maxWidth: 400, width: '100%', border: '1px solid var(--color-border)', boxShadow: '0 20px 40px rgba(0,0,0,0.3)' }}>
                        <h3 id="discard-title" style={{ margin: '0 0 8px', fontSize: 16, fontWeight: 700 }}>Discard Unsaved Changes?</h3>
                        <p style={{ margin: '0 0 20px', fontSize: 13, color: 'var(--color-text-muted)' }}>
                            You have unsaved changes. Any uploaded files from this editing session will be deleted immediately.
                        </p>
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                            <button
                                type="button"
                                onClick={() => setConfirmDiscardModal(false)}
                                style={{ padding: '8px 14px', background: 'var(--color-border)', border: 'none', borderRadius: 6, fontSize: 13, cursor: 'pointer' }}
                            >
                                Keep Editing
                            </button>
                            <button
                                type="button"
                                onClick={discardSessionUploadsAndClose}
                                style={{ padding: '8px 14px', background: '#ef4444', color: '#fff', border: 'none', borderRadius: 6, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
                            >
                                Discard & Close
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
