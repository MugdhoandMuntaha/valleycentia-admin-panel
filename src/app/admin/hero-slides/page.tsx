'use client';

import React, { useEffect, useState, useMemo, useRef } from 'react';
import Image from 'next/image';
import {
    Plus, Search, Edit2, Trash2, Image as ImageIcon, Eye,
    EyeOff, X, Loader2, ExternalLink, Upload, Film, RotateCcw,
} from 'lucide-react';
import { uploadFile, uploadVideoFile, deleteUploadedMedia } from '@/lib/upload';
import {
    formatFileSize,
    validateHeroVideoUrl,
    validateHeroSlideMedia,
    appendFirstFrameFragment,
    HERO_SLIDE_MEDIA_REQUIRED_MESSAGE,
} from '@/lib/heroSlideVideoUtils';
import {
    getAdminHeroSlides, createHeroSlide, updateHeroSlide, deleteHeroSlide,
} from '@/lib/db/adminQueries';
import type { AdminHeroSlide, HeroSlideFormData } from '@/lib/db/adminQueries';
import { useOverlayHistory } from '@/hooks/useOverlayHistory';

/* ===== Default form state ===== */
const emptyForm: HeroSlideFormData = {
    title: '',
    subtitle: '',
    cta_text: '',
    cta_link: '',
    image_url: '',
    mobile_image_url: '',
    video_url: '',
    video_poster_url: '',
    mobile_video_url: '',
    image_alt: '',
    background_color: '',
    text_color: '#ffffff',
    is_active: true,
    sort_order: 0,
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

export default function AdminHeroSlidesPage() {
    const [slides, setSlides] = useState<AdminHeroSlide[]>([]);
    const [loading, setLoading] = useState(true);
    const [query, setQuery] = useState('');

    // Modal
    const [modalOpen, setModalOpen] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [form, setForm] = useState<HeroSlideFormData>(emptyForm);
    const [initialFormSnapshot, setInitialFormSnapshot] = useState<string>(JSON.stringify(emptyForm));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [mediaError, setMediaError] = useState('');
    const [uploadingImage, setUploadingImage] = useState(false);
    const [uploadingMobileImage, setUploadingMobileImage] = useState(false);
    const [uploadingPosterImage, setUploadingPosterImage] = useState(false);

    // Video upload states
    const [uploadingVideo, setUploadingVideo] = useState(false);
    const [videoUploadProgress, setVideoUploadProgress] = useState(0);
    const [videoUploadError, setVideoUploadError] = useState('');
    const [lastFailedVideoFile, setLastFailedVideoFile] = useState<File | null>(null);
    const [videoMeta, setVideoMeta] = useState<{ name: string; size: number | null } | null>(null);
    const [confirmRemoveVideo, setConfirmRemoveVideo] = useState(false);
    const [confirmDiscardModal, setConfirmDiscardModal] = useState(false);

    // Track newly uploaded files during this modal session so we can clean them up if discarded
    const sessionUploadedUrlsRef = useRef<Set<string>>(new Set());
    const videoAbortRef = useRef<AbortController | null>(null);
    const desktopFileInputRef = useRef<HTMLInputElement | null>(null);
    const mobileFileInputRef = useRef<HTMLInputElement | null>(null);
    const videoFileInputRef = useRef<HTMLInputElement | null>(null);
    const posterFileInputRef = useRef<HTMLInputElement | null>(null);

    const isDirty = useMemo(() => {
        if (!modalOpen) return false;
        return JSON.stringify(form) !== initialFormSnapshot;
    }, [modalOpen, form, initialFormSnapshot]);

    useEffect(() => {
        if (!isDirty) return;
        const handleBeforeUnload = (e: BeforeUnloadEvent) => {
            e.preventDefault();
            e.returnValue = '';
        };
        window.addEventListener('beforeunload', handleBeforeUnload);
        return () => window.removeEventListener('beforeunload', handleBeforeUnload);
    }, [isDirty]);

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
    }

    function requestCloseModal() {
        if (saving) return;
        if (isDirty) {
            setConfirmDiscardModal(true);
            return;
        }
        void discardSessionUploadsAndClose();
    }

    useOverlayHistory({
        overlayId: 'admin-hero-slide-form-modal',
        isOpen: modalOpen,
        onClose: requestCloseModal,
    });

    // Delete confirmation
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const [deleting, setDeleting] = useState(false);

    useOverlayHistory({
        overlayId: 'admin-hero-slide-delete-dialog',
        isOpen: Boolean(deleteId),
        onClose: () => setDeleteId(null),
    });

    useEffect(() => { loadSlides(); }, []);

    async function loadSlides() {
        setLoading(true);
        try {
            const data = await getAdminHeroSlides();
            setSlides(data);
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : 'Failed to load hero slides';
            setError(msg);
        } finally {
            setLoading(false);
        }
    }

    const filtered = useMemo(() => {
        if (!query) return slides;
        const q = query.toLowerCase();
        return slides.filter(s =>
            s.title.toLowerCase().includes(q) ||
            (s.subtitle || '').toLowerCase().includes(q)
        );
    }, [slides, query]);

    // Probe file size via HEAD when an existing video URL is loaded in Edit mode
    useEffect(() => {
        if (!modalOpen || !form.video_url) {
            return;
        }
        const currentUrl = form.video_url.trim();
        const fileName = extractFilenameFromUrl(currentUrl);

        let cancelled = false;
        if (currentUrl.startsWith('/uploads/') || currentUrl.startsWith('http')) {
            fetch(currentUrl, { method: 'HEAD' })
                .then((res) => {
                    if (cancelled || !res.ok) return;
                    const len = res.headers.get('content-length');
                    const parsed = len ? parseInt(len, 10) : NaN;
                    if (Number.isFinite(parsed) && parsed > 0) {
                        setVideoMeta({ name: fileName, size: parsed });
                    }
                })
                .catch(() => { /* ignore HEAD probe failure */ });
        }
        return () => {
            cancelled = true;
        };
    }, [modalOpen, form.video_url]);

    // ===== Open modal =====
    function openCreate() {
        setEditingId(null);
        setForm(emptyForm);
        setInitialFormSnapshot(JSON.stringify(emptyForm));
        setError('');
        setMediaError('');
        setVideoUploadError('');
        setVideoUploadProgress(0);
        setLastFailedVideoFile(null);
        setVideoMeta(null);
        setConfirmRemoveVideo(false);
        setConfirmDiscardModal(false);
        sessionUploadedUrlsRef.current.clear();
        setModalOpen(true);
    }

    function openEdit(slide: AdminHeroSlide) {
        setEditingId(slide.id);
        const editForm: HeroSlideFormData = {
            title: slide.title,
            subtitle: slide.subtitle || '',
            cta_text: slide.cta_text || '',
            cta_link: slide.cta_link || '',
            image_url: slide.image_url || '',
            mobile_image_url: slide.mobile_image_url || '',
            video_url: slide.video_url || '',
            video_poster_url: slide.video_poster_url || '',
            mobile_video_url: slide.mobile_video_url || '',
            image_alt: slide.image_alt || '',
            background_color: slide.background_color || '',
            text_color: slide.text_color || '#ffffff',
            is_active: slide.is_active,
            sort_order: slide.sort_order,
        };
        setForm(editForm);
        setInitialFormSnapshot(JSON.stringify(editForm));
        setError('');
        setMediaError('');
        setVideoUploadError('');
        setVideoUploadProgress(0);
        setLastFailedVideoFile(null);
        setVideoMeta(
            slide.video_url
                ? { name: extractFilenameFromUrl(slide.video_url), size: null }
                : null
        );
        setConfirmRemoveVideo(false);
        setConfirmDiscardModal(false);
        sessionUploadedUrlsRef.current.clear();
        setModalOpen(true);
    }

    // ===== Form field updater (immediately clears stale media errors when media is added) =====
    function setField<K extends keyof HeroSlideFormData>(key: K, value: HeroSlideFormData[K]) {
        const next = { ...form, [key]: value };
        setForm(next);
        const hasAnyMedia = Boolean(
            next.image_url?.trim() ||
            next.mobile_image_url?.trim() ||
            next.video_url?.trim() ||
            next.mobile_video_url?.trim()
        );
        if (hasAnyMedia) {
            setMediaError('');
            if (error === HERO_SLIDE_MEDIA_REQUIRED_MESSAGE) {
                setError('');
            }
        }
    }

    // ===== Remove Desktop or Mobile Image =====
    async function handleRemoveImage(field: 'image_url' | 'mobile_image_url') {
        const currentUrl = form[field] || '';
        if (currentUrl && sessionUploadedUrlsRef.current.has(currentUrl)) {
            sessionUploadedUrlsRef.current.delete(currentUrl);
            await deleteUploadedMedia(currentUrl);
        }
        setField(field, '');
    }

    // ===== Video Upload Handler =====
    async function startVideoUpload(file: File) {
        setVideoUploadError('');
        setLastFailedVideoFile(null);
        setUploadingVideo(true);
        setVideoUploadProgress(1);

        const controller = new AbortController();
        videoAbortRef.current = controller;

        try {
            const uploaded = await uploadVideoFile(file, {
                onProgress: (pct) => setVideoUploadProgress(pct),
                signal: controller.signal,
            });

            // If we already uploaded an unsaved video in this modal session, clean it up
            if (form.video_url && sessionUploadedUrlsRef.current.has(form.video_url)) {
                sessionUploadedUrlsRef.current.delete(form.video_url);
                await deleteUploadedMedia(form.video_url);
            }

            sessionUploadedUrlsRef.current.add(uploaded.url);
            setField('video_url', uploaded.url);
            setVideoMeta({ name: uploaded.name, size: uploaded.size });
            setConfirmRemoveVideo(false);
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : 'Video upload failed';
            if (msg !== 'Upload cancelled') {
                setVideoUploadError(msg);
                setLastFailedVideoFile(file);
            }
        } finally {
            setUploadingVideo(false);
            setVideoUploadProgress(0);
            videoAbortRef.current = null;
            if (videoFileInputRef.current) {
                videoFileInputRef.current.value = '';
            }
        }
    }

    function cancelVideoUpload() {
        if (videoAbortRef.current) {
            videoAbortRef.current.abort();
            videoAbortRef.current = null;
        }
        setUploadingVideo(false);
        setVideoUploadProgress(0);
    }

    async function handleConfirmRemoveVideo() {
        const currentVideoUrl = form.video_url || '';
        // Only delete immediately if it was a newly uploaded session file;
        // if it belongs to the persisted slide in DB, updateHeroSlide will delete it ONLY after save succeeds.
        if (currentVideoUrl && sessionUploadedUrlsRef.current.has(currentVideoUrl)) {
            sessionUploadedUrlsRef.current.delete(currentVideoUrl);
            await deleteUploadedMedia(currentVideoUrl);
        }
        setField('video_url', '');
        setVideoMeta(null);
        setConfirmRemoveVideo(false);
        setVideoUploadError('');
    }

    // ===== Save (create / update) =====
    async function handleSave() {
        if (!form.title.trim()) {
            setError('Title is required');
            return;
        }

        const mediaValidation = validateHeroSlideMedia({
            image_url: form.image_url,
            mobile_image_url: form.mobile_image_url,
            video_url: form.video_url,
            mobile_video_url: form.mobile_video_url,
            video_poster_url: form.video_poster_url,
        });

        if (!mediaValidation.valid) {
            if (mediaValidation.mediaError) {
                setMediaError(mediaValidation.mediaError);
                setError('');
            } else {
                setMediaError('');
                setError(mediaValidation.error || HERO_SLIDE_MEDIA_REQUIRED_MESSAGE);
            }
            return;
        }

        setSaving(true);
        setError('');
        setMediaError('');
        try {
            if (editingId) {
                const res = await updateHeroSlide(editingId, form);
                if (res.error) {
                    if (res.error === HERO_SLIDE_MEDIA_REQUIRED_MESSAGE) {
                        setMediaError(res.error);
                    } else {
                        setError(res.error);
                    }
                    return;
                }
            } else {
                const res = await createHeroSlide(form);
                if (res.error) {
                    if (res.error === HERO_SLIDE_MEDIA_REQUIRED_MESSAGE) {
                        setMediaError(res.error);
                    } else {
                        setError(res.error);
                    }
                    return;
                }
            }
            // Save succeeded — clear session upload tracking so they are kept
            sessionUploadedUrlsRef.current.clear();
            setConfirmDiscardModal(false);
            setConfirmRemoveVideo(false);
            setModalOpen(false);
            await loadSlides();
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : 'An error occurred while saving';
            setError(msg);
        } finally {
            setSaving(false);
        }
    }

    // ===== Delete =====
    async function handleDelete() {
        if (!deleteId) return;
        setDeleting(true);
        try {
            const res = await deleteHeroSlide(deleteId);
            if (res.error) { setError(res.error); }
            await loadSlides();
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : 'Failed to delete hero slide';
            setError(msg);
        } finally {
            setDeleting(false);
            setDeleteId(null);
        }
    }

    const previewVideoCheck = validateHeroVideoUrl(form.video_url);
    const hasValidVideoPreview = Boolean(form.video_url?.trim() && previewVideoCheck.valid);

    // ═══════════════════════════════════════════════════════════ RENDER
    return (
        <div>
            {error && !modalOpen && (
                <div style={{
                    padding: '12px 16px', marginBottom: 16, borderRadius: 8,
                    background: 'var(--color-danger-bg)', border: '1px solid rgba(239, 68, 68, 0.35)',
                    color: 'var(--color-danger-text)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
                    fontSize: 13,
                }}>
                    <span>{error}</span>
                    <button
                        type="button"
                        onClick={() => void loadSlides()}
                        style={{
                            padding: '5px 12px', borderRadius: 6, border: '1px solid rgba(239,68,68,0.4)',
                            background: 'transparent', color: 'var(--color-danger-text)', cursor: 'pointer', fontSize: 12, fontWeight: 600,
                        }}
                    >
                        Retry
                    </button>
                </div>
            )}
            {/* Header */}
            <div style={{
                display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 28,
                flexWrap: 'wrap', gap: 16,
            }}>
                <div>
                    <h1 style={{ fontSize: 28, fontWeight: 800, fontFamily: "'Outfit', sans-serif", marginBottom: 4 }}>
                        Hero Slides
                    </h1>
                    <p style={{ color: 'var(--color-text-muted)', fontSize: 14 }}>
                        Manage hero carousel banners on the homepage
                    </p>
                </div>
                <button
                    onClick={openCreate}
                    style={{
                        display: 'inline-flex', alignItems: 'center', gap: 8,
                        padding: '10px 20px', background: 'var(--gradient-accent)',
                        color: '#0a0a0b', borderRadius: 'var(--radius-md)',
                        fontSize: 14, fontWeight: 600, border: 'none', cursor: 'pointer',
                        transition: 'opacity var(--transition-fast)',
                    }}
                >
                    <Plus size={16} /> Add Slide
                </button>
            </div>

            {/* Search */}
            <div style={{
                display: 'flex', alignItems: 'center', gap: 10,
                background: 'var(--color-bg-secondary)',
                border: '1px solid var(--color-border)',
                borderRadius: 'var(--radius-md)', padding: '8px 14px',
                marginBottom: 24, maxWidth: 400,
            }}>
                <Search size={16} style={{ color: 'var(--color-text-muted)', flexShrink: 0 }} />
                <input
                    type="text"
                    placeholder="Search slides..."
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    style={{
                        flex: 1, background: 'none', border: 'none', outline: 'none',
                        color: 'var(--color-text-primary)', fontSize: 14,
                        fontFamily: "'Inter', sans-serif",
                    }}
                />
            </div>

            {/* Loading */}
            {loading ? (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 80 }}>
                    <Loader2 size={28} style={{ color: 'var(--color-accent)', animation: 'spin 1s linear infinite' }} />
                </div>
            ) : filtered.length === 0 ? (
                <div style={{
                    textAlign: 'center', padding: 80, color: 'var(--color-text-muted)',
                    background: 'var(--color-bg-secondary)',
                    border: '1px solid var(--color-border)',
                    borderRadius: 'var(--radius-lg)',
                }}>
                    <ImageIcon size={40} style={{ marginBottom: 12, opacity: 0.4 }} />
                    <p style={{ fontSize: 16, fontWeight: 600 }}>No hero slides found</p>
                    <p style={{ fontSize: 13, marginTop: 4 }}>Create your first slide to get started</p>
                </div>
            ) : (
                /* ===== Slides Grid ===== */
                <div style={{
                    display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
                    gap: 20,
                }}>
                    {filtered.map((slide) => {
                        const thumbnailImg = slide.image_url || slide.video_poster_url || slide.mobile_image_url || null;
                        const thumbnailVideo = slide.video_url || slide.mobile_video_url || null;
                        return (
                            <div key={slide.id} style={{
                                background: 'var(--color-bg-secondary)',
                                border: '1px solid var(--color-border)',
                                borderRadius: 'var(--radius-lg)',
                                overflow: 'hidden',
                                transition: 'border-color var(--transition-fast)',
                            }}>
                                {/* Media Thumbnail Preview (supports Image-only, Video-only, and Both) */}
                                <div style={{
                                    position: 'relative', width: '100%', height: 160,
                                    background: slide.background_color || '#1a1a2e',
                                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                                    overflow: 'hidden',
                                }}>
                                    {thumbnailImg ? (
                                        <Image
                                            src={thumbnailImg}
                                            alt={slide.image_alt || slide.title}
                                            fill
                                            sizes="400px"
                                            style={{ objectFit: 'cover' }}
                                        />
                                    ) : thumbnailVideo ? (
                                        <video
                                            src={appendFirstFrameFragment(thumbnailVideo) || thumbnailVideo}
                                            muted
                                            playsInline
                                            preload="metadata"
                                            aria-label={slide.image_alt || slide.title}
                                            style={{
                                                width: '100%',
                                                height: '100%',
                                                objectFit: 'cover',
                                                display: 'block',
                                            }}
                                        />
                                    ) : (
                                        <div style={{
                                            display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6,
                                            color: 'var(--color-text-muted)', fontSize: 12,
                                        }}>
                                            <Film size={24} style={{ opacity: 0.5 }} />
                                            <span>No media</span>
                                        </div>
                                    )}

                                    {thumbnailVideo && (
                                        <span style={{
                                            position: 'absolute', top: 10, left: 10,
                                            display: 'inline-flex', alignItems: 'center', gap: 4,
                                            padding: '3px 9px', borderRadius: 20,
                                            fontSize: 11, fontWeight: 600,
                                            background: 'rgba(10,10,11,0.72)',
                                            color: '#ffffff',
                                            backdropFilter: 'blur(6px)',
                                        }}>
                                            <Film size={11} /> {thumbnailImg ? 'Video' : 'Video Only'}
                                        </span>
                                    )}
                                    {/* Active badge */}
                                    <span style={{
                                        position: 'absolute', top: 10, right: 10,
                                        display: 'inline-flex', alignItems: 'center', gap: 4,
                                        padding: '3px 10px', borderRadius: 20,
                                        fontSize: 11, fontWeight: 600,
                                        background: slide.is_active ? 'rgba(34,197,94,0.15)' : 'rgba(239,68,68,0.15)',
                                        color: slide.is_active ? '#22c55e' : '#ef4444',
                                        backdropFilter: 'blur(6px)',
                                    }}>
                                        {slide.is_active ? <Eye size={12} /> : <EyeOff size={12} />}
                                        {slide.is_active ? 'Active' : 'Hidden'}
                                    </span>
                                </div>

                                {/* Info */}
                                <div style={{ padding: '14px 16px' }}>
                                    <h3 style={{
                                        fontSize: 15, fontWeight: 700, marginBottom: 4,
                                        color: 'var(--color-text-primary)',
                                        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                                    }}>
                                        {slide.title}
                                    </h3>
                                    {slide.subtitle && (
                                        <p style={{
                                            fontSize: 12, color: 'var(--color-text-muted)', marginBottom: 8,
                                            whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                                        }}>
                                            {slide.subtitle}
                                        </p>
                                    )}
                                    <div style={{
                                        display: 'flex', alignItems: 'center', gap: 8, fontSize: 12,
                                        color: 'var(--color-text-muted)', marginBottom: 12,
                                    }}>
                                        {slide.cta_text && (
                                            <span style={{
                                                display: 'inline-flex', alignItems: 'center', gap: 4,
                                                background: 'var(--color-accent-glow)', color: 'var(--color-accent)',
                                                padding: '2px 8px', borderRadius: 4, fontWeight: 600,
                                            }}>
                                                <ExternalLink size={10} /> {slide.cta_text}
                                            </span>
                                        )}
                                        <span>Order: {slide.sort_order}</span>
                                    </div>

                                    {/* Actions */}
                                    <div style={{ display: 'flex', gap: 8 }}>
                                        <button
                                            onClick={() => openEdit(slide)}
                                            style={{
                                                flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                                                padding: '8px 0', background: 'var(--color-accent-glow)',
                                                color: 'var(--color-accent)', border: 'none', borderRadius: 'var(--radius-md)',
                                                fontSize: 12, fontWeight: 600, cursor: 'pointer',
                                                transition: 'opacity var(--transition-fast)',
                                            }}
                                        >
                                            <Edit2 size={13} /> Edit
                                        </button>
                                        <button
                                            onClick={() => setDeleteId(slide.id)}
                                            style={{
                                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                                                padding: '8px 14px', background: 'rgba(239,68,68,0.1)',
                                                color: '#ef4444', border: 'none', borderRadius: 'var(--radius-md)',
                                                fontSize: 12, fontWeight: 600, cursor: 'pointer',
                                                transition: 'opacity var(--transition-fast)',
                                            }}
                                        >
                                            <Trash2 size={13} />
                                        </button>
                                    </div>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {/* ═══════════════ CREATE / EDIT MODAL ═══════════════ */}
            {modalOpen && (
                <div
                    className="hero-slide-modal-backdrop"
                    style={{
                        position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)',
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        zIndex: 100, backdropFilter: 'blur(4px)', padding: 16,
                    }}
                    onClick={requestCloseModal}
                >
                    <div
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="slide-modal-title"
                        className="hero-slide-modal-dialog"
                        style={{
                            background: 'var(--color-bg-secondary)',
                            border: '1px solid var(--color-border)',
                            borderRadius: 'var(--radius-lg)',
                            width: '100%', maxWidth: 620, maxHeight: '90vh',
                            overflowY: 'auto', overflowX: 'hidden',
                            padding: 24, boxSizing: 'border-box',
                        }}
                        onClick={(e) => e.stopPropagation()}
                    >
                        {/* Modal Header */}
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
                            <h2 id="slide-modal-title" style={{ fontSize: 20, fontWeight: 700, fontFamily: "'Outfit', sans-serif" }}>
                                {editingId ? 'Edit Slide' : 'Create Slide'}
                            </h2>
                            <button
                                type="button"
                                aria-label="Close slide modal"
                                onClick={requestCloseModal}
                                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-text-muted)', padding: 4 }}
                            >
                                <X size={18} />
                            </button>
                        </div>

                        {/* Unsaved changes confirmation banner */}
                        {confirmDiscardModal && (
                            <div
                                role="alert"
                                style={{
                                    background: 'rgba(245, 158, 11, 0.12)',
                                    border: '1px solid rgba(245, 158, 11, 0.35)',
                                    borderRadius: 'var(--radius-md)',
                                    padding: '10px 14px',
                                    marginBottom: 16,
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    flexWrap: 'wrap',
                                    gap: 12,
                                }}
                            >
                                <span style={{ fontSize: 12, color: 'var(--color-warning-text)', fontWeight: 500 }}>
                                    You have unsaved changes. Discard them?
                                </span>
                                <div style={{ display: 'flex', gap: 8 }}>
                                    <button
                                        type="button"
                                        onClick={() => setConfirmDiscardModal(false)}
                                        style={{
                                            padding: '4px 10px',
                                            fontSize: 12,
                                            fontWeight: 600,
                                            borderRadius: 6,
                                            border: '1px solid var(--color-border)',
                                            background: 'var(--color-bg-tertiary)',
                                            color: 'var(--color-text-secondary)',
                                            cursor: 'pointer',
                                        }}
                                    >
                                        Keep Editing
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => void discardSessionUploadsAndClose()}
                                        style={{
                                            padding: '4px 10px',
                                            fontSize: 12,
                                            fontWeight: 600,
                                            borderRadius: 6,
                                            border: 'none',
                                            background: '#ef4444',
                                            color: '#ffffff',
                                            cursor: 'pointer',
                                        }}
                                    >
                                        Discard
                                    </button>
                                </div>
                            </div>
                        )}

                        {error && (
                            <div
                                role="alert"
                                aria-live="assertive"
                                style={{
                                    background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)',
                                    borderRadius: 'var(--radius-md)', padding: '10px 14px', marginBottom: 16,
                                    color: '#ef4444', fontSize: 13, fontWeight: 500,
                                }}
                            >
                                {error}
                            </div>
                        )}

                        {/* ═══════════════ MEDIA GROUP (Image or Video Required) ═══════════════ */}
                        <div
                            role="group"
                            aria-labelledby="slide-media-group-heading"
                            style={{ marginBottom: 18 }}
                        >
                            <div style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                flexWrap: 'wrap',
                                gap: 6,
                                marginBottom: 10,
                            }}>
                                <span
                                    id="slide-media-group-heading"
                                    style={{
                                        fontSize: 11.5,
                                        fontWeight: 600,
                                        color: 'var(--color-text-secondary)',
                                        letterSpacing: 0.3,
                                    }}
                                >
                                    Slide Media <span style={{ color: 'var(--color-text-muted)', fontWeight: 500 }}>— Image or video required</span>
                                </span>
                                <span style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                                    Add an image, a video, or both.
                                </span>
                            </div>

                            {/* Media Group Validation Error (shown once near the media fields with aria-live) */}
                            <div aria-live="polite">
                                {mediaError && (
                                    <div
                                        role="alert"
                                        data-testid="hero-slide-media-error"
                                        style={{
                                            background: 'rgba(239,68,68,0.1)',
                                            border: '1px solid rgba(239,68,68,0.35)',
                                            borderRadius: 'var(--radius-md)',
                                            padding: '9px 12px',
                                            marginBottom: 12,
                                            color: '#ef4444',
                                            fontSize: 12.5,
                                            fontWeight: 600,
                                        }}
                                    >
                                        {mediaError}
                                    </div>
                                )}
                            </div>

                            {/* 2-Column Equal Grid on Desktop (>=600px), Single Column on Mobile (<600px) */}
                            <div className="hero-slide-media-grid">
                                {/* Left Column: Desktop Image URL + Preview */}
                                <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                                    <label htmlFor="slide-desktop-image-url" style={labelStyle}>Desktop Image URL</label>
                                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', width: '100%', minWidth: 0 }}>
                                        <input
                                            id="slide-desktop-image-url"
                                            type="text"
                                            value={form.image_url}
                                            onChange={(e) => setField('image_url', e.target.value)}
                                            placeholder="https://... or /uploads/..."
                                            style={{ ...inputStyle, flex: 1, minWidth: 0 }}
                                        />
                                        <button
                                            type="button"
                                            disabled={uploadingImage}
                                            onClick={() => desktopFileInputRef.current?.click()}
                                            style={uploadBtnStyle(uploadingImage)}
                                        >
                                            <Upload size={14} />
                                            {uploadingImage ? '...' : 'Upload'}
                                        </button>
                                        <input
                                            ref={desktopFileInputRef}
                                            type="file"
                                            accept="image/jpeg,image/png,image/webp"
                                            disabled={uploadingImage}
                                            style={{ display: 'none' }}
                                            onChange={async (e) => {
                                                const file = e.target.files?.[0];
                                                if (!file) return;
                                                setUploadingImage(true);
                                                try {
                                                    const url = await uploadFile(file);
                                                    sessionUploadedUrlsRef.current.add(url);
                                                    setField('image_url', url);
                                                } catch (err: unknown) {
                                                    setError(err instanceof Error ? err.message : 'Upload failed');
                                                } finally {
                                                    setUploadingImage(false);
                                                    e.target.value = '';
                                                }
                                            }}
                                        />
                                    </div>
                                    <p style={{
                                        fontSize: 11,
                                        lineHeight: 1.4,
                                        color: 'var(--color-text-muted)',
                                        marginTop: 6,
                                        marginBottom: 0,
                                    }}>
                                        Recommended: 1920x700 or larger (JPG, PNG, WebP under 5 MB).
                                    </p>
                                    {form.image_url && (
                                        <div style={{
                                            marginTop: 10,
                                            borderRadius: 'var(--radius-md)',
                                            overflow: 'hidden',
                                            border: '1px solid var(--color-border)',
                                            background: 'var(--color-bg-tertiary, #1a1a1d)',
                                        }}>
                                            <div style={{ position: 'relative', width: '100%', height: 112 }}>
                                                <Image src={form.image_url} alt="Desktop Preview" fill sizes="300px" style={{ objectFit: 'cover' }} />
                                            </div>
                                            <div style={{
                                                padding: '5px 8px',
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'space-between',
                                                gap: 6,
                                                borderTop: '1px solid var(--color-border)',
                                            }}>
                                                <span style={{
                                                    fontSize: 11,
                                                    color: 'var(--color-text-muted)',
                                                    whiteSpace: 'nowrap',
                                                    overflow: 'hidden',
                                                    textOverflow: 'ellipsis',
                                                    minWidth: 0,
                                                    flex: 1,
                                                }}>
                                                    {extractFilenameFromUrl(form.image_url)}
                                                </span>
                                                <button
                                                    type="button"
                                                    onClick={() => void handleRemoveImage('image_url')}
                                                    style={{
                                                        display: 'inline-flex',
                                                        alignItems: 'center',
                                                        gap: 4,
                                                        padding: '3px 7px',
                                                        borderRadius: 5,
                                                        border: 'none',
                                                        background: 'rgba(239,68,68,0.12)',
                                                        color: '#ef4444',
                                                        fontSize: 10.5,
                                                        fontWeight: 600,
                                                        cursor: 'pointer',
                                                        flexShrink: 0,
                                                    }}
                                                >
                                                    <Trash2 size={11} /> Remove
                                                </button>
                                            </div>
                                        </div>
                                    )}
                                </div>

                                {/* Right Column: Mobile Image URL + Preview + VIDEO (OPTIONAL) in the Red Zone */}
                                <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
                                    <div style={{ minWidth: 0 }}>
                                        <label htmlFor="slide-mobile-image-url" style={labelStyle}>Mobile Image URL (Square)</label>
                                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', width: '100%', minWidth: 0 }}>
                                            <input
                                                id="slide-mobile-image-url"
                                                type="text"
                                                value={form.mobile_image_url}
                                                onChange={(e) => setField('mobile_image_url', e.target.value)}
                                                placeholder="https://... or /uploads/..."
                                                style={{ ...inputStyle, flex: 1, minWidth: 0 }}
                                            />
                                            <button
                                                type="button"
                                                disabled={uploadingMobileImage}
                                                onClick={() => mobileFileInputRef.current?.click()}
                                                style={uploadBtnStyle(uploadingMobileImage)}
                                            >
                                                <Upload size={14} />
                                                {uploadingMobileImage ? '...' : 'Upload'}
                                            </button>
                                            <input
                                                ref={mobileFileInputRef}
                                                type="file"
                                                accept="image/jpeg,image/png,image/webp"
                                                disabled={uploadingMobileImage}
                                                style={{ display: 'none' }}
                                                onChange={async (e) => {
                                                    const file = e.target.files?.[0];
                                                    if (!file) return;
                                                    setUploadingMobileImage(true);
                                                    try {
                                                        const url = await uploadFile(file);
                                                        sessionUploadedUrlsRef.current.add(url);
                                                        setField('mobile_image_url', url);
                                                    } catch (err: unknown) {
                                                        setError(err instanceof Error ? err.message : 'Upload failed');
                                                    } finally {
                                                        setUploadingMobileImage(false);
                                                        e.target.value = '';
                                                    }
                                                }}
                                            />
                                        </div>
                                        {form.mobile_image_url && (
                                            <div style={{
                                                marginTop: 8,
                                                borderRadius: 'var(--radius-md)',
                                                overflow: 'hidden',
                                                border: '1px solid var(--color-border)',
                                                background: 'var(--color-bg-tertiary, #1a1a1d)',
                                            }}>
                                                <div style={{ position: 'relative', width: '100%', height: 84 }}>
                                                    <Image src={form.mobile_image_url} alt="Mobile Preview" fill sizes="300px" style={{ objectFit: 'cover' }} />
                                                </div>
                                                <div style={{
                                                    padding: '5px 8px',
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'space-between',
                                                    gap: 6,
                                                    borderTop: '1px solid var(--color-border)',
                                                }}>
                                                    <span style={{
                                                        fontSize: 11,
                                                        color: 'var(--color-text-muted)',
                                                        whiteSpace: 'nowrap',
                                                        overflow: 'hidden',
                                                        textOverflow: 'ellipsis',
                                                        minWidth: 0,
                                                        flex: 1,
                                                    }}>
                                                        {extractFilenameFromUrl(form.mobile_image_url)}
                                                    </span>
                                                    <button
                                                        type="button"
                                                        onClick={() => void handleRemoveImage('mobile_image_url')}
                                                        style={{
                                                            display: 'inline-flex',
                                                            alignItems: 'center',
                                                            gap: 4,
                                                            padding: '3px 7px',
                                                            borderRadius: 5,
                                                            border: 'none',
                                                            background: 'rgba(239,68,68,0.12)',
                                                            color: '#ef4444',
                                                            fontSize: 10.5,
                                                            fontWeight: 600,
                                                            cursor: 'pointer',
                                                            flexShrink: 0,
                                                        }}
                                                    >
                                                        <Trash2 size={11} /> Remove
                                                    </button>
                                                </div>
                                            </div>
                                        )}
                                    </div>

                                    {/* ── VIDEO (OPTIONAL) Block in the Red Zone ── */}
                                    <div data-testid="hero-slide-video-field-block" style={{ minWidth: 0 }}>
                                        <label htmlFor="slide-video-url" style={labelStyle}>Video (Optional)</label>
                                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', width: '100%', minWidth: 0 }}>
                                            <input
                                                id="slide-video-url"
                                                type="text"
                                                value={form.video_url || ''}
                                                onChange={(e) => {
                                                    const val = e.target.value;
                                                    setField('video_url', val);
                                                    setVideoUploadError('');
                                                    setConfirmRemoveVideo(false);
                                                    if (val.trim()) {
                                                        setVideoMeta({ name: extractFilenameFromUrl(val.trim()), size: null });
                                                    } else {
                                                        setVideoMeta(null);
                                                    }
                                                }}
                                                placeholder="https://... (.mp4 / .webm)"
                                                aria-describedby="slide-video-helper-text"
                                                style={{ ...inputStyle, flex: 1, minWidth: 0 }}
                                            />
                                            <button
                                                type="button"
                                                disabled={uploadingVideo}
                                                onClick={() => videoFileInputRef.current?.click()}
                                                style={uploadBtnStyle(uploadingVideo)}
                                            >
                                                <Upload size={14} />
                                                {uploadingVideo ? `${videoUploadProgress}%` : 'Upload'}
                                            </button>
                                            <input
                                                ref={videoFileInputRef}
                                                type="file"
                                                accept="video/mp4,video/webm,.mp4,.webm"
                                                disabled={uploadingVideo}
                                                style={{ display: 'none' }}
                                                onChange={(e) => {
                                                    const file = e.target.files?.[0];
                                                    if (!file) return;
                                                    void startVideoUpload(file);
                                                }}
                                            />
                                        </div>

                                        {/* Helper Text */}
                                        <p
                                            id="slide-video-helper-text"
                                            style={{
                                                fontSize: 11,
                                                lineHeight: 1.4,
                                                color: 'var(--color-text-muted)',
                                                marginTop: 6,
                                                marginBottom: 0,
                                            }}
                                        >
                                            Muted, looping, plays automatically. Recommended: MP4 (H.264), under 20 MB, 1920x1080 or smaller, 5 to 15 seconds.
                                        </p>

                                        {/* Upload Progress Bar + Cancel */}
                                        {uploadingVideo && (
                                            <div
                                                role="status"
                                                aria-live="polite"
                                                style={{
                                                    marginTop: 8,
                                                    padding: '8px 10px',
                                                    borderRadius: 'var(--radius-md)',
                                                    background: 'var(--color-bg-tertiary, #1a1a1d)',
                                                    border: '1px solid var(--color-border)',
                                                }}
                                            >
                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                                                    <span style={{ fontSize: 11, color: 'var(--color-text-secondary)', fontWeight: 600 }}>
                                                        Uploading video… {videoUploadProgress}%
                                                    </span>
                                                    <button
                                                        type="button"
                                                        onClick={cancelVideoUpload}
                                                        style={{
                                                            background: 'none',
                                                            border: 'none',
                                                            color: '#ef4444',
                                                            fontSize: 11,
                                                            fontWeight: 600,
                                                            cursor: 'pointer',
                                                            padding: 0,
                                                        }}
                                                    >
                                                        Cancel
                                                    </button>
                                                </div>
                                                <div style={{
                                                    width: '100%',
                                                    height: 5,
                                                    borderRadius: 999,
                                                    background: 'var(--color-subtle-bg)',
                                                    overflow: 'hidden',
                                                }}>
                                                    <div style={{
                                                        width: `${videoUploadProgress}%`,
                                                        height: '100%',
                                                        background: 'var(--gradient-accent)',
                                                        transition: 'width 0.15s ease',
                                                    }} />
                                                </div>
                                            </div>
                                        )}

                                        {/* Upload / URL Validation Error + Retry */}
                                        <div aria-live="polite">
                                            {(videoUploadError || (form.video_url?.trim() && !previewVideoCheck.valid)) && (
                                                <div
                                                    role="alert"
                                                    style={{
                                                        marginTop: 8,
                                                        padding: '8px 10px',
                                                        borderRadius: 'var(--radius-md)',
                                                        background: 'rgba(239,68,68,0.1)',
                                                        border: '1px solid rgba(239,68,68,0.3)',
                                                        color: '#ef4444',
                                                        fontSize: 11.5,
                                                        display: 'flex',
                                                        alignItems: 'center',
                                                        justifyContent: 'space-between',
                                                        flexWrap: 'wrap',
                                                        gap: 8,
                                                    }}
                                                >
                                                    <span>{videoUploadError || previewVideoCheck.error}</span>
                                                    {lastFailedVideoFile && (
                                                        <button
                                                            type="button"
                                                            onClick={() => void startVideoUpload(lastFailedVideoFile)}
                                                            style={{
                                                                display: 'inline-flex',
                                                                alignItems: 'center',
                                                                gap: 4,
                                                                padding: '3px 8px',
                                                                borderRadius: 4,
                                                                border: '1px solid rgba(239,68,68,0.4)',
                                                                background: 'rgba(239,68,68,0.15)',
                                                                color: '#ef4444',
                                                                fontSize: 11,
                                                                fontWeight: 600,
                                                                cursor: 'pointer',
                                                                flexShrink: 0,
                                                            }}
                                                        >
                                                            <RotateCcw size={11} /> Retry
                                                        </button>
                                                    )}
                                                </div>
                                            )}
                                        </div>

                                        {/* Video Preview Slot (Fixed 16:9 aspect ratio so modal never jumps) */}
                                        {hasValidVideoPreview && (
                                            <div
                                                data-testid="hero-slide-video-preview"
                                                style={{
                                                    marginTop: 8,
                                                    borderRadius: 'var(--radius-md)',
                                                    border: '1px solid var(--color-border)',
                                                    background: 'var(--color-bg-tertiary, #1a1a1d)',
                                                    overflow: 'hidden',
                                                }}
                                            >
                                                <div
                                                    style={{
                                                        position: 'relative',
                                                        width: '100%',
                                                        aspectRatio: '16 / 9',
                                                        maxHeight: 96,
                                                        background: form.background_color || '#0a0a0b',
                                                        overflow: 'hidden',
                                                    }}
                                                >
                                                    <video
                                                        key={form.video_url}
                                                        src={
                                                            form.video_poster_url || form.image_url
                                                                ? form.video_url
                                                                : (appendFirstFrameFragment(form.video_url) || form.video_url)
                                                        }
                                                        poster={form.video_poster_url || form.image_url || undefined}
                                                        muted
                                                        loop
                                                        playsInline
                                                        preload="metadata"
                                                        onMouseEnter={(e) => { e.currentTarget.play().catch(() => {}); }}
                                                        onMouseLeave={(e) => {
                                                            e.currentTarget.pause();
                                                            try { e.currentTarget.currentTime = 0; } catch {}
                                                        }}
                                                        style={{
                                                            width: '100%',
                                                            height: '100%',
                                                            objectFit: 'cover',
                                                            display: 'block',
                                                        }}
                                                    />
                                                    <span
                                                        style={{
                                                            position: 'absolute',
                                                            bottom: 6,
                                                            left: 6,
                                                            padding: '2px 6px',
                                                            borderRadius: 4,
                                                            background: 'rgba(0,0,0,0.7)',
                                                            color: '#ffffff',
                                                            fontSize: 10,
                                                            fontWeight: 600,
                                                            pointerEvents: 'none',
                                                        }}
                                                    >
                                                        Hover to preview
                                                    </span>
                                                </div>

                                                {/* File Metadata + Remove Video Button / Confirmation */}
                                                <div style={{
                                                    padding: '6px 10px',
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'space-between',
                                                    flexWrap: 'wrap',
                                                    gap: 8,
                                                    borderTop: '1px solid var(--color-border)',
                                                }}>
                                                    <div style={{ minWidth: 0, flex: '1 1 110px' }}>
                                                        <div style={{
                                                            fontSize: 11,
                                                            fontWeight: 600,
                                                            color: 'var(--color-text-primary)',
                                                            whiteSpace: 'nowrap',
                                                            overflow: 'hidden',
                                                            textOverflow: 'ellipsis',
                                                        }}>
                                                            {videoMeta?.name || extractFilenameFromUrl(form.video_url || '')}
                                                        </div>
                                                        {videoMeta?.size ? (
                                                            <div style={{ fontSize: 10, color: 'var(--color-text-muted)' }}>
                                                                {formatFileSize(videoMeta.size)}
                                                            </div>
                                                        ) : null}
                                                    </div>

                                                    {!confirmRemoveVideo ? (
                                                        <button
                                                            type="button"
                                                            onClick={() => setConfirmRemoveVideo(true)}
                                                            style={{
                                                                display: 'inline-flex',
                                                                alignItems: 'center',
                                                                gap: 4,
                                                                padding: '4px 8px',
                                                                borderRadius: 6,
                                                                border: 'none',
                                                                background: 'rgba(239,68,68,0.12)',
                                                                color: '#ef4444',
                                                                fontSize: 11,
                                                                fontWeight: 600,
                                                                cursor: 'pointer',
                                                                flexShrink: 0,
                                                            }}
                                                        >
                                                            <Trash2 size={11} /> Remove video
                                                        </button>
                                                    ) : (
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                                                            <button
                                                                type="button"
                                                                onClick={() => setConfirmRemoveVideo(false)}
                                                                style={{
                                                                    padding: '3px 7px',
                                                                    borderRadius: 5,
                                                                    border: '1px solid var(--color-border)',
                                                                    background: 'var(--color-bg-secondary)',
                                                                    color: 'var(--color-text-secondary)',
                                                                    fontSize: 10.5,
                                                                    fontWeight: 600,
                                                                    cursor: 'pointer',
                                                                }}
                                                            >
                                                                Cancel
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => void handleConfirmRemoveVideo()}
                                                                style={{
                                                                    padding: '3px 8px',
                                                                    borderRadius: 5,
                                                                    border: 'none',
                                                                    background: '#ef4444',
                                                                    color: '#ffffff',
                                                                    fontSize: 10.5,
                                                                    fontWeight: 600,
                                                                    cursor: 'pointer',
                                                                }}
                                                            >
                                                                Confirm Remove
                                                            </button>
                                                        </div>
                                                    )}
                                                </div>

                                                {/* Optional Poster Image Field */}
                                                <div style={{
                                                    padding: '6px 10px 8px',
                                                    borderTop: '1px solid var(--color-border)',
                                                    background: 'rgba(0,0,0,0.18)',
                                                }}>
                                                    <label htmlFor="slide-video-poster-url" style={{ ...labelStyle, fontSize: 10, marginBottom: 4 }}>
                                                        Poster Image (optional, defaults to the video&apos;s first frame if there is no desktop image)
                                                    </label>
                                                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', width: '100%', minWidth: 0 }}>
                                                        <input
                                                            id="slide-video-poster-url"
                                                            type="text"
                                                            value={form.video_poster_url || ''}
                                                            onChange={(e) => setField('video_poster_url', e.target.value)}
                                                            placeholder={form.image_url || "Defaults to video's first frame"}
                                                            style={{ ...inputStyle, padding: '6px 10px', fontSize: 12, flex: 1, minWidth: 0 }}
                                                        />
                                                        <button
                                                            type="button"
                                                            disabled={uploadingPosterImage}
                                                            onClick={() => posterFileInputRef.current?.click()}
                                                            style={{
                                                                ...uploadBtnStyle(uploadingPosterImage),
                                                                padding: '6px 10px',
                                                                fontSize: 11.5,
                                                            }}
                                                        >
                                                            <Upload size={12} />
                                                            {uploadingPosterImage ? '...' : 'Poster'}
                                                        </button>
                                                        <input
                                                            ref={posterFileInputRef}
                                                            type="file"
                                                            accept="image/jpeg,image/png,image/webp"
                                                            disabled={uploadingPosterImage}
                                                            style={{ display: 'none' }}
                                                            onChange={async (e) => {
                                                                const file = e.target.files?.[0];
                                                                if (!file) return;
                                                                setUploadingPosterImage(true);
                                                                try {
                                                                    const url = await uploadFile(file);
                                                                    sessionUploadedUrlsRef.current.add(url);
                                                                    setField('video_poster_url', url);
                                                                } catch (err: unknown) {
                                                                    setError(err instanceof Error ? err.message : 'Poster upload failed');
                                                                } finally {
                                                                    setUploadingPosterImage(false);
                                                                    e.target.value = '';
                                                                }
                                                            }}
                                                        />
                                                    </div>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* Title */}
                        <div style={{ marginBottom: 16 }}>
                            <label htmlFor="slide-title-input" style={labelStyle}>Title *</label>
                            <input
                                id="slide-title-input"
                                type="text"
                                value={form.title}
                                onChange={(e) => setField('title', e.target.value)}
                                placeholder="Banner headline"
                                style={inputStyle}
                            />
                        </div>

                        {/* Subtitle */}
                        <div style={{ marginBottom: 16 }}>
                            <label htmlFor="slide-subtitle-input" style={labelStyle}>Subtitle</label>
                            <textarea
                                id="slide-subtitle-input"
                                value={form.subtitle}
                                onChange={(e) => setField('subtitle', e.target.value)}
                                placeholder="Short description"
                                rows={2}
                                style={{ ...inputStyle, resize: 'vertical' }}
                            />
                        </div>

                        {/* Image Alt */}
                        <div style={{ marginBottom: 16 }}>
                            <label htmlFor="slide-alt-input" style={labelStyle}>Image Alt Text</label>
                            <input
                                id="slide-alt-input"
                                type="text"
                                value={form.image_alt}
                                onChange={(e) => setField('image_alt', e.target.value)}
                                placeholder="Accessibility description"
                                style={inputStyle}
                            />
                        </div>

                        {/* CTA Row */}
                        <div className="hero-slide-two-col-row" style={{ marginBottom: 16 }}>
                            <div style={{ minWidth: 0 }}>
                                <label htmlFor="slide-cta-text" style={labelStyle}>CTA Text</label>
                                <input
                                    id="slide-cta-text"
                                    type="text"
                                    value={form.cta_text}
                                    onChange={(e) => setField('cta_text', e.target.value)}
                                    placeholder="Shop Now"
                                    style={inputStyle}
                                />
                            </div>
                            <div style={{ minWidth: 0 }}>
                                <label htmlFor="slide-cta-link" style={labelStyle}>CTA Link</label>
                                <input
                                    id="slide-cta-link"
                                    type="text"
                                    value={form.cta_link}
                                    onChange={(e) => setField('cta_link', e.target.value)}
                                    placeholder="/shop"
                                    style={inputStyle}
                                />
                            </div>
                        </div>

                        {/* Colors Row */}
                        <div className="hero-slide-two-col-row" style={{ marginBottom: 16 }}>
                            <div style={{ minWidth: 0 }}>
                                <label htmlFor="slide-bg-color" style={labelStyle}>Background Color</label>
                                <div style={{ display: 'flex', gap: 8, minWidth: 0 }}>
                                    <input
                                        type="color"
                                        aria-label="Background color picker"
                                        value={form.background_color || '#1a1a2e'}
                                        onChange={(e) => setField('background_color', e.target.value)}
                                        style={{ width: 40, height: 38, border: 'none', cursor: 'pointer', borderRadius: 'var(--radius-md)', flexShrink: 0 }}
                                    />
                                    <input
                                        id="slide-bg-color"
                                        type="text"
                                        value={form.background_color}
                                        onChange={(e) => setField('background_color', e.target.value)}
                                        placeholder="#1a1a2e"
                                        style={{ ...inputStyle, flex: 1, minWidth: 0 }}
                                    />
                                </div>
                            </div>
                            <div style={{ minWidth: 0 }}>
                                <label htmlFor="slide-text-color" style={labelStyle}>Text Color</label>
                                <div style={{ display: 'flex', gap: 8, minWidth: 0 }}>
                                    <input
                                        type="color"
                                        aria-label="Text color picker"
                                        value={form.text_color || '#ffffff'}
                                        onChange={(e) => setField('text_color', e.target.value)}
                                        style={{ width: 40, height: 38, border: 'none', cursor: 'pointer', borderRadius: 'var(--radius-md)', flexShrink: 0 }}
                                    />
                                    <input
                                        id="slide-text-color"
                                        type="text"
                                        value={form.text_color}
                                        onChange={(e) => setField('text_color', e.target.value)}
                                        placeholder="#ffffff"
                                        style={{ ...inputStyle, flex: 1, minWidth: 0 }}
                                    />
                                </div>
                            </div>
                        </div>

                        {/* Sort Order + Active */}
                        <div className="hero-slide-two-col-row" style={{ marginBottom: 24 }}>
                            <div style={{ minWidth: 0 }}>
                                <label htmlFor="slide-sort-order" style={labelStyle}>Sort Order</label>
                                <input
                                    id="slide-sort-order"
                                    type="number"
                                    value={form.sort_order}
                                    onChange={(e) => setField('sort_order', parseInt(e.target.value) || 0)}
                                    style={inputStyle}
                                />
                            </div>
                            <div style={{ minWidth: 0 }}>
                                <label style={labelStyle}>Status</label>
                                <button
                                    type="button"
                                    onClick={() => setField('is_active', !form.is_active)}
                                    style={{
                                        width: '100%', padding: '10px 14px', borderRadius: 'var(--radius-md)',
                                        border: '1px solid var(--color-border)',
                                        background: form.is_active ? 'rgba(34,197,94,0.1)' : 'rgba(239,68,68,0.1)',
                                        color: form.is_active ? '#22c55e' : '#ef4444',
                                        fontSize: 13, fontWeight: 600, cursor: 'pointer',
                                        display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                                        fontFamily: "'Inter', sans-serif",
                                    }}
                                >
                                    {form.is_active ? <Eye size={14} /> : <EyeOff size={14} />}
                                    {form.is_active ? 'Active' : 'Hidden'}
                                </button>
                            </div>
                        </div>

                        {/* Save Button */}
                        <button
                            type="button"
                            onClick={handleSave}
                            disabled={saving || uploadingVideo}
                            style={{
                                width: '100%', padding: '12px 0', background: 'var(--gradient-accent)',
                                color: '#0a0a0b', border: 'none', borderRadius: 'var(--radius-md)',
                                fontSize: 14, fontWeight: 700, cursor: (saving || uploadingVideo) ? 'wait' : 'pointer',
                                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
                                opacity: (saving || uploadingVideo) ? 0.7 : 1,
                                fontFamily: "'Inter', sans-serif",
                            }}
                        >
                            {saving ? <Loader2 size={16} style={{ animation: 'spin 1s linear infinite' }} /> : null}
                            {editingId ? 'Update Slide' : 'Create Slide'}
                        </button>
                    </div>
                </div>
            )}

            {/* ═══════════════ DELETE CONFIRMATION ═══════════════ */}
            {deleteId && (
                <div style={{
                    position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    zIndex: 100, backdropFilter: 'blur(4px)', padding: 16,
                }}
                    onClick={() => setDeleteId(null)}
                >
                    <div
                        style={{
                            background: 'var(--color-bg-secondary)',
                            border: '1px solid var(--color-border)',
                            borderRadius: 'var(--radius-lg)',
                            padding: 28, maxWidth: 400, width: '100%', textAlign: 'center',
                        }}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <Trash2 size={32} style={{ color: '#ef4444', marginBottom: 12 }} />
                        <h3 style={{ fontSize: 18, fontWeight: 700, marginBottom: 8, fontFamily: "'Outfit', sans-serif" }}>
                            Delete Slide?
                        </h3>
                        <p style={{ color: 'var(--color-text-muted)', fontSize: 13, marginBottom: 24 }}>
                            This action cannot be undone. The slide and its uploaded media will be permanently removed from the hero carousel.
                        </p>
                        <div style={{ display: 'flex', gap: 12 }}>
                            <button
                                onClick={() => setDeleteId(null)}
                                style={{
                                    flex: 1, padding: '10px 0', background: 'var(--color-bg-tertiary)',
                                    color: 'var(--color-text-secondary)', border: '1px solid var(--color-border)',
                                    borderRadius: 'var(--radius-md)', fontSize: 13, fontWeight: 600, cursor: 'pointer',
                                    fontFamily: "'Inter', sans-serif",
                                }}
                            >
                                Cancel
                            </button>
                            <button
                                onClick={handleDelete}
                                disabled={deleting}
                                style={{
                                    flex: 1, padding: '10px 0', background: '#ef4444',
                                    color: '#fff', border: 'none', borderRadius: 'var(--radius-md)',
                                    fontSize: 13, fontWeight: 600, cursor: deleting ? 'wait' : 'pointer',
                                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                                    opacity: deleting ? 0.7 : 1,
                                    fontFamily: "'Inter', sans-serif",
                                }}
                            >
                                {deleting ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Trash2 size={14} />}
                                Delete
                            </button>
                        </div>
                    </div>
                </div>
            )}

            <style>{`
                @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
                .hero-slide-media-grid {
                    display: grid;
                    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
                    gap: 16px;
                    align-items: start;
                }
                .hero-slide-two-col-row {
                    display: grid;
                    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
                    gap: 12px;
                }
                @media (max-width: 600px) {
                    .hero-slide-media-grid {
                        grid-template-columns: minmax(0, 1fr);
                        gap: 12px;
                    }
                    .hero-slide-two-col-row {
                        grid-template-columns: minmax(0, 1fr);
                    }
                    .hero-slide-modal-dialog {
                        padding: 16px !important;
                    }
                }
            `}</style>
        </div>
    );
}

/* ===== Shared styles ===== */
const labelStyle: React.CSSProperties = {
    display: 'block', fontSize: 12, fontWeight: 600,
    color: 'var(--color-text-secondary)', marginBottom: 6,
    fontFamily: "'Inter', sans-serif", textTransform: 'uppercase',
    letterSpacing: 0.5,
};

const inputStyle: React.CSSProperties = {
    width: '100%', padding: '10px 12px',
    background: 'var(--color-bg-tertiary, #1a1a1d)',
    border: '1px solid var(--color-border)',
    borderRadius: 'var(--radius-md)',
    color: 'var(--color-text-primary)',
    fontSize: 14, fontFamily: "'Inter', sans-serif",
    outline: 'none',
    boxSizing: 'border-box',
};

function uploadBtnStyle(busy: boolean): React.CSSProperties {
    return {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        padding: '10px 12px',
        background: 'var(--color-bg-secondary)',
        border: '1px solid var(--color-border)',
        borderRadius: 'var(--radius-md)',
        color: 'var(--color-text-secondary)',
        cursor: busy ? 'not-allowed' : 'pointer',
        fontSize: 13,
        fontWeight: 500,
        transition: 'all var(--transition-fast)',
        opacity: busy ? 0.7 : 1,
        whiteSpace: 'nowrap',
        flexShrink: 0,
        fontFamily: "'Inter', sans-serif",
    };
}
