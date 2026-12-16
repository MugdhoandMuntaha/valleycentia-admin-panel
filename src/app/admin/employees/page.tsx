'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
    UserPlus,
    Search,
    ShieldCheck,
    KeyRound,
    Edit3,
    Ban,
    CheckCircle2,
    Copy,
    Check,
    X,
    Loader2,
    Users,
    Briefcase,
    AlertTriangle,
    ChevronDown,
    ChevronRight,
    Lock,
} from 'lucide-react';
import {
    AdminEmployeeDto,
    createAdminEmployee,
    getAdminEmployees,
    resetAdminEmployeePassword,
    toggleAdminEmployeeStatus,
    updateAdminEmployee,
} from '@/lib/db/adminQueries';
import {
    DEFAULT_STAFF_ORDER_TAB_PERMISSIONS,
    EMPLOYEE_POST_PRESETS,
    generateBaseUsername,
    hasAdminPanelAccess,
    hasMainOmsAccess,
    hasStaffOmsAccess,
    sanitizeStaffPermissions,
    STAFF_PERMISSION_CATALOG,
    STAFF_PERMISSION_GROUPS,
    StaffPermission,
    StaffPermissionGroup,
} from '@/lib/staffPermissions';

const DEFAULT_STAFF_PERMISSIONS: StaffPermission[] = STAFF_PERMISSION_CATALOG.filter(
    (p) => p.defaultEnabled
).map((p) => p.key);

const buildInitialExpandedGroups = (
    activePerms?: StaffPermission[]
): Record<StaffPermissionGroup, boolean> => {
    const map = {} as Record<StaffPermissionGroup, boolean>;
    for (const grp of STAFF_PERMISSION_GROUPS) {
        const hasActiveInGroup = activePerms
            ? STAFF_PERMISSION_CATALOG.some(
                (p) => p.group === grp.key && activePerms.includes(p.key)
            )
            : false;
        map[grp.key] = grp.defaultExpanded || hasActiveInGroup;
    }
    return map;
};

export default function AdminEmployeesPage() {
    const [employees, setEmployees] = useState<AdminEmployeeDto[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [searchQuery, setSearchQuery] = useState('');
    const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'suspended'>('all');

    // Modal state: create / edit
    const [modalMode, setModalMode] = useState<'create' | 'edit' | null>(null);
    const [editingEmployee, setEditingEmployee] = useState<AdminEmployeeDto | null>(null);
    const [saving, setSaving] = useState(false);

    // Form fields
    const [fullName, setFullName] = useState('');
    const [post, setPost] = useState(EMPLOYEE_POST_PRESETS[2].post);
    const [department, setDepartment] = useState(EMPLOYEE_POST_PRESETS[2].department);
    const [phone, setPhone] = useState('');
    const [email, setEmail] = useState('');
    const [orderCapacity, setOrderCapacity] = useState(50);
    const [permissions, setPermissions] = useState<StaffPermission[]>(DEFAULT_STAFF_PERMISSIONS);
    const [expandedGroups, setExpandedGroups] = useState<Record<StaffPermissionGroup, boolean>>(
        () => buildInitialExpandedGroups()
    );

    // Credentials reveal modal after create or password reset
    const [revealedCreds, setRevealedCreds] = useState<{
        title: string;
        employeeName: string;
        username: string;
        password: string;
        email: string;
    } | null>(null);
    const [copiedField, setCopiedField] = useState<string | null>(null);
    const [busyId, setBusyId] = useState<string | null>(null);

    const staffOmsLoginUrl =
        process.env.NEXT_PUBLIC_STAFF_OMS_URL
            ? `${process.env.NEXT_PUBLIC_STAFF_OMS_URL.replace(/\/staff\/?$/, '')}/auth`
            : process.env.NODE_ENV === 'development'
                ? 'http://localhost:3003/auth'
                : 'https://staff-oms-valleycentia.vercel.app/auth';

    const loadEmployees = async () => {
        setLoading(true);
        setError(null);
        try {
            const res = await getAdminEmployees();
            if (res.error) setError(res.error);
            setEmployees(res.employees || []);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load employees');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        const timer = window.setTimeout(() => {
            void loadEmployees();
        }, 0);
        return () => window.clearTimeout(timer);
    }, []);

    const filteredEmployees = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        return employees.filter((emp) => {
            if (statusFilter !== 'all' && emp.status !== statusFilter) return false;
            if (!q) return true;
            return (
                emp.fullName.toLowerCase().includes(q) ||
                emp.username.toLowerCase().includes(q) ||
                emp.post.toLowerCase().includes(q) ||
                emp.department.toLowerCase().includes(q) ||
                emp.email.toLowerCase().includes(q) ||
                emp.employeeCode.toLowerCase().includes(q)
            );
        });
    }, [employees, searchQuery, statusFilter]);

    const openCreateModal = () => {
        setModalMode('create');
        setEditingEmployee(null);
        setFullName('');
        setPost(EMPLOYEE_POST_PRESETS[2].post);
        setDepartment(EMPLOYEE_POST_PRESETS[2].department);
        setPhone('');
        setEmail('');
        setOrderCapacity(50);
        setPermissions(DEFAULT_STAFF_PERMISSIONS);
        setExpandedGroups(buildInitialExpandedGroups(DEFAULT_STAFF_PERMISSIONS));
        setError(null);
    };

    const openEditModal = (emp: AdminEmployeeDto) => {
        setModalMode('edit');
        setEditingEmployee(emp);
        setFullName(emp.fullName);
        setPost(emp.post);
        setDepartment(emp.department);
        setPhone(emp.phone || '');
        setEmail(emp.email);
        setOrderCapacity(emp.orderCapacity);
        const hasExplicitTabPerms = emp.permissions.some((k) => k.startsWith('orders:tab_'));
        const hasOrdersAccess =
            emp.permissions.includes('orders:view') || emp.permissions.includes('orders:view_all_store');
        const initialPermissions =
            !hasExplicitTabPerms && hasOrdersAccess
                ? sanitizeStaffPermissions([...emp.permissions, ...DEFAULT_STAFF_ORDER_TAB_PERMISSIONS])
                : emp.permissions;
        setPermissions(initialPermissions);
        setExpandedGroups(buildInitialExpandedGroups(initialPermissions));
        setError(null);
    };

    const applyPreset = (presetPost: string) => {
        const found = EMPLOYEE_POST_PRESETS.find((p) => p.post === presetPost);
        if (!found) return;
        setPost(found.post);
        setDepartment(found.department);
        const nextPerms = sanitizeStaffPermissions(found.permissions);
        setPermissions(nextPerms);
        setExpandedGroups(buildInitialExpandedGroups(nextPerms));
    };

    const togglePermission = (key: StaffPermission) => {
        setPermissions((prev) => {
            if (prev.includes(key)) {
                const next = prev.filter((k) => k !== key);
                if (next.length === 0) return prev;
                return sanitizeStaffPermissions(next);
            }
            return sanitizeStaffPermissions([...prev, key]);
        });
    };

    const setGroupPermissions = (groupKey: StaffPermissionGroup, selectAll: boolean) => {
        const groupKeys = STAFF_PERMISSION_CATALOG.filter((p) => p.group === groupKey).map((p) => p.key);
        setPermissions((prev) => {
            if (selectAll) {
                return sanitizeStaffPermissions([...prev, ...groupKeys]);
            }
            const next = prev.filter((k) => !groupKeys.includes(k));
            if (next.length === 0) {
                return ['orders:view'];
            }
            return sanitizeStaffPermissions(next);
        });
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setSaving(true);
        setError(null);
        try {
            if (modalMode === 'create') {
                const res = await createAdminEmployee({
                    fullName,
                    post,
                    department,
                    phone: phone || undefined,
                    email: email || undefined,
                    orderCapacity,
                    permissions,
                });
                if (!res.success || !res.credentials || !res.employee) {
                    setError(res.error || 'Failed to add employee');
                    return;
                }
                setEmployees((prev) => [res.employee!, ...prev]);
                setModalMode(null);
                setRevealedCreds({
                    title: 'Employee Created & Credentials Generated',
                    employeeName: res.employee.fullName,
                    username: res.credentials.username,
                    password: res.credentials.password,
                    email: res.credentials.email,
                });
            } else if (modalMode === 'edit' && editingEmployee) {
                const res = await updateAdminEmployee(editingEmployee.id, {
                    fullName,
                    post,
                    department,
                    phone,
                    email,
                    orderCapacity,
                    permissions,
                });
                if (!res.success || !res.employee) {
                    setError(res.error || 'Failed to update employee');
                    return;
                }
                setEmployees((prev) =>
                    prev.map((item) => (item.id === res.employee!.id ? res.employee! : item))
                );
                setModalMode(null);
            }
        } finally {
            setSaving(false);
        }
    };

    const handleResetPassword = async (emp: AdminEmployeeDto) => {
        setBusyId(emp.id);
        setError(null);
        try {
            const res = await resetAdminEmployeePassword(emp.id);
            if (!res.success || !res.password) {
                setError(res.error || 'Failed to reset password');
                return;
            }
            setEmployees((prev) =>
                prev.map((e) => (e.id === emp.id ? { ...e, mustChangePassword: true, passwordChangedAt: null } : e))
            );
            setRevealedCreds({
                title: 'New Random 6-Digit Password Generated',
                employeeName: emp.fullName,
                username: res.username || emp.username,
                password: res.password,
                email: res.email || emp.email,
            });
        } finally {
            setBusyId(null);
        }
    };

    const handleToggleStatus = async (emp: AdminEmployeeDto) => {
        const nextStatus = emp.status === 'active' ? 'suspended' : 'active';
        setBusyId(emp.id);
        setError(null);
        try {
            const res = await toggleAdminEmployeeStatus(emp.id, nextStatus);
            if (!res.success) {
                setError(res.error || 'Failed to change employee status');
                return;
            }
            setEmployees((prev) =>
                prev.map((e) => (e.id === emp.id ? { ...e, status: nextStatus } : e))
            );
        } finally {
            setBusyId(null);
        }
    };

    const copyText = async (label: string, val: string) => {
        try {
            await navigator.clipboard.writeText(val);
            setCopiedField(label);
            window.setTimeout(() => setCopiedField(null), 2000);
        } catch {
            // ignore clipboard failures
        }
    };

    const activeCount = employees.filter((e) => e.status === 'active').length;
    const suspendedCount = employees.filter((e) => e.status === 'suspended').length;
    const totalOpenAssigned = employees.reduce((sum, e) => sum + e.openOrdersCount, 0);
    const previewUsername = generateBaseUsername(fullName);

    return (
        <div style={{ maxWidth: 1240, margin: '0 auto', paddingBottom: 48 }}>
            {/* Header */}
            <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 16,
                flexWrap: 'wrap',
                marginBottom: 24,
            }}>
                <div>
                    <h1 style={{
                        fontSize: 28,
                        fontWeight: 800,
                        fontFamily: "'Outfit', sans-serif",
                        color: 'var(--color-text-primary)',
                        marginBottom: 4,
                    }}>
                        Employee Management
                    </h1>
                    <p style={{ fontSize: 14, color: 'var(--color-text-muted)' }}>
                        Create Staff OMS accounts, assign posts &amp; authorizations, and manage auto-generated 6-digit credentials.
                    </p>
                </div>
                <button
                    type="button"
                    onClick={openCreateModal}
                    style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '10px 18px',
                        borderRadius: 'var(--radius-md)',
                        border: 'none',
                        background: 'var(--gradient-accent)',
                        color: '#0a0a0b',
                        fontWeight: 700,
                        fontSize: 13.5,
                        cursor: 'pointer',
                    }}
                >
                    <UserPlus size={16} />
                    Add Employee
                </button>
            </div>

            {error && (
                <div style={{
                    background: 'var(--color-danger-bg)',
                    border: '1px solid var(--color-danger-text)',
                    color: 'var(--color-danger-text)',
                    borderRadius: 'var(--radius-md)',
                    padding: '10px 14px',
                    fontSize: 13,
                    marginBottom: 18,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                }}>
                    <AlertTriangle size={16} />
                    {error}
                </div>
            )}

            {/* Summary KPI Strip */}
            <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                gap: 16,
                marginBottom: 24,
            }}>
                {[
                    { label: 'Total Employees', value: employees.length, icon: Users, color: 'var(--color-text-accent)', bg: 'var(--color-accent-glow)' },
                    { label: 'Active Staff', value: activeCount, icon: CheckCircle2, color: 'var(--color-success-text)', bg: 'var(--color-success-bg)' },
                    { label: 'Suspended', value: suspendedCount, icon: Ban, color: 'var(--color-danger-text)', bg: 'var(--color-danger-bg)' },
                    { label: 'Open Assigned Orders', value: totalOpenAssigned, icon: Briefcase, color: 'var(--color-info-text)', bg: 'var(--color-info-bg)' },
                ].map((stat) => {
                    const Icon = stat.icon;
                    return (
                        <div
                            key={stat.label}
                            style={{
                                background: 'var(--color-bg-secondary)',
                                border: '1px solid var(--color-border)',
                                borderRadius: 'var(--radius-lg)',
                                padding: 18,
                                display: 'flex',
                                alignItems: 'center',
                                gap: 14,
                            }}
                        >
                            <div style={{
                                width: 42,
                                height: 42,
                                borderRadius: 'var(--radius-md)',
                                background: stat.bg,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                            }}>
                                <Icon size={20} style={{ color: stat.color }} />
                            </div>
                            <div>
                                <div style={{ fontSize: 22, fontWeight: 800, color: 'var(--color-text-primary)', fontFamily: "'Outfit', sans-serif" }}>
                                    {loading ? '—' : stat.value}
                                </div>
                                <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{stat.label}</div>
                            </div>
                        </div>
                    );
                })}
            </div>

            {/* Filter Toolbar */}
            <div style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
                marginBottom: 18,
            }}>
                <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    background: 'var(--color-bg-secondary)',
                    border: '1px solid var(--color-border)',
                    borderRadius: 'var(--radius-md)',
                    padding: '8px 12px',
                    flex: '1 1 280px',
                    maxWidth: 420,
                }}>
                    <Search size={15} style={{ color: 'var(--color-text-muted)' }} />
                    <input
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search by name, @username, post, or code..."
                        style={{
                            border: 'none',
                            outline: 'none',
                            background: 'transparent',
                            color: 'var(--color-text-primary)',
                            fontSize: 13,
                            width: '100%',
                        }}
                    />
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                    {(['all', 'active', 'suspended'] as const).map((tab) => (
                        <button
                            key={tab}
                            type="button"
                            onClick={() => setStatusFilter(tab)}
                            style={{
                                padding: '7px 13px',
                                borderRadius: 'var(--radius-md)',
                                border: `1px solid ${statusFilter === tab ? 'var(--color-accent)' : 'var(--color-border)'}`,
                                background: statusFilter === tab ? 'var(--color-accent-glow)' : 'var(--color-bg-secondary)',
                                color: statusFilter === tab ? 'var(--color-text-accent)' : 'var(--color-text-secondary)',
                                fontSize: 12.5,
                                fontWeight: 700,
                                cursor: 'pointer',
                                textTransform: 'capitalize',
                            }}
                        >
                            {tab}
                        </button>
                    ))}
                </div>
            </div>

            {/* Employees List */}
            <div style={{
                background: 'var(--color-bg-secondary)',
                border: '1px solid var(--color-border)',
                borderRadius: 'var(--radius-lg)',
                overflow: 'hidden',
            }}>
                {loading ? (
                    <div style={{ padding: 48, textAlign: 'center', color: 'var(--color-text-muted)' }}>
                        <Loader2 size={26} style={{ animation: 'spin 1s linear infinite', margin: '0 auto 8px' }} />
                        Loading employees...
                        <style>{`@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
                    </div>
                ) : filteredEmployees.length === 0 ? (
                    <div style={{ padding: 48, textAlign: 'center', color: 'var(--color-text-muted)', fontSize: 14 }}>
                        No employees found. Click <strong>Add Employee</strong> to create a Staff OMS account.
                    </div>
                ) : (
                    <div style={{ display: 'flex', flexDirection: 'column' }}>
                        {filteredEmployees.map((emp, idx) => (
                            <div
                                key={emp.id}
                                style={{
                                    padding: '18px 20px',
                                    borderTop: idx === 0 ? 'none' : '1px solid var(--color-border)',
                                    display: 'flex',
                                    justifyContent: 'space-between',
                                    alignItems: 'flex-start',
                                    gap: 16,
                                    flexWrap: 'wrap',
                                }}
                            >
                                <div style={{ minWidth: 260, flex: '1 1 360px' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                                        <span style={{ fontSize: 15.5, fontWeight: 700, color: 'var(--color-text-primary)' }}>
                                            {emp.fullName}
                                        </span>
                                        <span style={{
                                            fontSize: 12,
                                            fontWeight: 700,
                                            fontFamily: 'monospace',
                                            padding: '2px 8px',
                                            borderRadius: 6,
                                            background: 'var(--color-bg-tertiary)',
                                            color: 'var(--color-text-accent)',
                                            border: '1px solid var(--color-border)',
                                        }}>
                                            @{emp.username}
                                        </span>
                                        {emp.employeeCode && (
                                            <span style={{ fontSize: 11.5, color: 'var(--color-text-muted)' }}>
                                                {emp.employeeCode}
                                            </span>
                                        )}
                                        <span style={{
                                            fontSize: 11,
                                            fontWeight: 700,
                                            padding: '2px 9px',
                                            borderRadius: 999,
                                            background: emp.status === 'active' ? 'var(--color-success-bg)' : 'var(--color-danger-bg)',
                                            color: emp.status === 'active' ? 'var(--color-success-text)' : 'var(--color-danger-text)',
                                        }}>
                                            {emp.status === 'active' ? 'Active' : 'Suspended'}
                                        </span>
                                    </div>

                                    <div style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginTop: 4 }}>
                                        <strong>{emp.post}</strong> · {emp.department}
                                        {emp.phone ? ` · ${emp.phone}` : ''}
                                        {' · '}Open Orders: <strong>{emp.openOrdersCount}/{emp.orderCapacity}</strong>
                                        {' · '}Password:{' '}
                                        <span style={{ color: emp.mustChangePassword ? 'var(--color-warning-text)' : 'var(--color-success-text)', fontWeight: 600 }}>
                                            {emp.mustChangePassword ? 'Admin 6-digit default' : 'Changed by staff'}
                                        </span>
                                    </div>

                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
                                        {hasStaffOmsAccess(emp.permissions) && (
                                            <span style={{
                                                fontSize: 10.5,
                                                fontWeight: 800,
                                                padding: '3px 8px',
                                                borderRadius: 6,
                                                background: 'var(--color-accent-glow)',
                                                color: 'var(--color-text-accent)',
                                                border: '1px solid var(--color-accent)',
                                            }}>
                                                Staff OMS
                                            </span>
                                        )}
                                        {hasMainOmsAccess(emp.permissions) && (
                                            <span style={{
                                                fontSize: 10.5,
                                                fontWeight: 800,
                                                padding: '3px 8px',
                                                borderRadius: 6,
                                                background: 'var(--color-info-bg)',
                                                color: 'var(--color-info-text)',
                                                border: '1px solid var(--color-border)',
                                            }}>
                                                Main OMS
                                            </span>
                                        )}
                                        {hasAdminPanelAccess(emp.permissions) && (
                                            <span style={{
                                                fontSize: 10.5,
                                                fontWeight: 800,
                                                padding: '3px 8px',
                                                borderRadius: 6,
                                                background: 'var(--color-warning-bg)',
                                                color: 'var(--color-warning-text)',
                                                border: '1px solid var(--color-border)',
                                            }}>
                                                Admin Panel
                                            </span>
                                        )}
                                        {emp.permissions.slice(0, 10).map((perm) => {
                                            const meta = STAFF_PERMISSION_CATALOG.find((c) => c.key === perm);
                                            return (
                                                <span
                                                    key={perm}
                                                    style={{
                                                        fontSize: 11,
                                                        fontWeight: 600,
                                                        padding: '3px 8px',
                                                        borderRadius: 6,
                                                        background: meta?.sensitive ? 'var(--color-danger-bg)' : 'var(--color-bg-tertiary)',
                                                        color: meta?.sensitive ? 'var(--color-danger-text)' : 'var(--color-text-secondary)',
                                                        border: '1px solid var(--color-border)',
                                                    }}
                                                >
                                                    {meta?.label || perm}
                                                </span>
                                            );
                                        })}
                                        {emp.permissions.length > 10 && (
                                            <span
                                                style={{
                                                    fontSize: 11,
                                                    fontWeight: 700,
                                                    padding: '3px 8px',
                                                    borderRadius: 6,
                                                    background: 'var(--color-bg-tertiary)',
                                                    color: 'var(--color-text-muted)',
                                                    border: '1px solid var(--color-border)',
                                                }}
                                            >
                                                +{emp.permissions.length - 10} more
                                            </span>
                                        )}
                                    </div>
                                </div>

                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                    <button
                                        type="button"
                                        onClick={() => openEditModal(emp)}
                                        disabled={busyId === emp.id}
                                        style={actionButtonStyle}
                                    >
                                        <Edit3 size={13} /> Edit &amp; Auth
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => void handleResetPassword(emp)}
                                        disabled={busyId === emp.id}
                                        style={actionButtonStyle}
                                    >
                                        <KeyRound size={13} /> Reset 6-Digit Pass
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => void handleToggleStatus(emp)}
                                        disabled={busyId === emp.id}
                                        style={{
                                            ...actionButtonStyle,
                                            color: emp.status === 'active' ? 'var(--color-danger-text)' : 'var(--color-success-text)',
                                        }}
                                    >
                                        {emp.status === 'active' ? <Ban size={13} /> : <CheckCircle2 size={13} />}
                                        {emp.status === 'active' ? 'Suspend' : 'Activate'}
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>

            {/* Create / Edit Modal */}
            {modalMode && (
                <div style={modalBackdropStyle}>
                    <div style={modalCardStyle}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 }}>
                            <div>
                                <h2 style={{ fontSize: 19, fontWeight: 800, color: 'var(--color-text-primary)', margin: 0 }}>
                                    {modalMode === 'create' ? 'Add New Employee' : `Edit ${editingEmployee?.fullName}`}
                                </h2>
                                    <p style={{ fontSize: 12.5, color: 'var(--color-text-muted)', marginTop: 2 }}>
                                    Configure employee post, daily capacity, and full Admin, Main OMS, and Staff OMS authorizations.
                                </p>
                            </div>
                            <button type="button" onClick={() => setModalMode(null)} style={iconCloseStyle}>
                                <X size={18} />
                            </button>
                        </div>

                        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                                <div>
                                    <label style={labelStyle}>Employee Full Name *</label>
                                    <input
                                        required
                                        value={fullName}
                                        onChange={(e) => setFullName(e.target.value)}
                                        placeholder="e.g. Rahim Uddin"
                                        style={inputStyle}
                                    />
                                    {modalMode === 'create' && fullName.trim().length >= 2 && (
                                        <div style={{ fontSize: 11.5, color: 'var(--color-text-accent)', marginTop: 4 }}>
                                            Auto Username: <strong>@{previewUsername}</strong>
                                        </div>
                                    )}
                                </div>
                                <div>
                                    <label style={labelStyle}>Phone</label>
                                    <input
                                        value={phone}
                                        onChange={(e) => setPhone(e.target.value)}
                                        placeholder="01XXXXXXXXX"
                                        style={inputStyle}
                                    />
                                </div>
                                <div>
                                    <label style={labelStyle}>Email (Optional — auto-assigned if blank)</label>
                                    <input
                                        type="email"
                                        value={email}
                                        onChange={(e) => setEmail(e.target.value)}
                                        placeholder={fullName.trim() ? `${previewUsername}@staff.valleycentia.local` : 'optional'}
                                        style={inputStyle}
                                    />
                                </div>
                                <div>
                                    <label style={labelStyle}>Open Order Capacity</label>
                                    <input
                                        type="number"
                                        min={1}
                                        max={500}
                                        value={orderCapacity}
                                        onChange={(e) => setOrderCapacity(Number(e.target.value) || 50)}
                                        style={inputStyle}
                                    />
                                </div>
                            </div>

                            {/* Post Presets */}
                            <div>
                                <label style={labelStyle}>Quick Post Presets</label>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                                    {EMPLOYEE_POST_PRESETS.map((preset) => {
                                        const selected = post === preset.post;
                                        return (
                                            <button
                                                key={preset.post}
                                                type="button"
                                                onClick={() => applyPreset(preset.post)}
                                                style={{
                                                    padding: '6px 11px',
                                                    borderRadius: 8,
                                                    border: `1px solid ${selected ? 'var(--color-accent)' : 'var(--color-border)'}`,
                                                    background: selected ? 'var(--color-accent-glow)' : 'var(--color-bg-tertiary)',
                                                    color: selected ? 'var(--color-text-accent)' : 'var(--color-text-secondary)',
                                                    fontSize: 12,
                                                    fontWeight: 700,
                                                    cursor: 'pointer',
                                                }}
                                            >
                                                {preset.post}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>

                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                                <div>
                                    <label style={labelStyle}>Post / Designation *</label>
                                    <input
                                        required
                                        value={post}
                                        onChange={(e) => setPost(e.target.value)}
                                        placeholder="e.g. Senior Order Executive"
                                        style={inputStyle}
                                    />
                                </div>
                                <div>
                                    <label style={labelStyle}>Department</label>
                                    <input
                                        value={department}
                                        onChange={(e) => setDepartment(e.target.value)}
                                        placeholder="Operations"
                                        style={inputStyle}
                                    />
                                </div>
                            </div>

                            {/* Granular Multi-Panel Authorizations */}
                            <div>
                                <div style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: 10,
                                    flexWrap: 'wrap',
                                    marginBottom: 10,
                                }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                        <ShieldCheck size={15} style={{ color: 'var(--color-text-accent)' }} />
                                        <label style={{ ...labelStyle, marginBottom: 0 }}>
                                            Granular Authorizations across All Panels
                                        </label>
                                    </div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                const allOpen = STAFF_PERMISSION_GROUPS.every((g) => !!expandedGroups[g.key]);
                                                const next = {} as Record<StaffPermissionGroup, boolean>;
                                                for (const g of STAFF_PERMISSION_GROUPS) {
                                                    next[g.key] = !allOpen;
                                                }
                                                setExpandedGroups(next);
                                            }}
                                            style={{
                                                fontSize: 11,
                                                fontWeight: 700,
                                                padding: '4px 10px',
                                                borderRadius: 6,
                                                border: '1px solid var(--color-border)',
                                                background: 'var(--color-bg-tertiary)',
                                                color: 'var(--color-text-secondary)',
                                                cursor: 'pointer',
                                            }}
                                        >
                                            {STAFF_PERMISSION_GROUPS.every((g) => !!expandedGroups[g.key])
                                                ? 'Collapse All'
                                                : 'Expand All'}
                                        </button>
                                        <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--color-text-accent)' }}>
                                            {permissions.length} / {STAFF_PERMISSION_CATALOG.length} active
                                        </span>
                                    </div>
                                </div>

                                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                                    {STAFF_PERMISSION_GROUPS.map((grp) => {
                                        const groupItems = STAFF_PERMISSION_CATALOG.filter((p) => p.group === grp.key);
                                        const activeInGroup = groupItems.filter((p) => permissions.includes(p.key)).length;
                                        const isExpanded = !!expandedGroups[grp.key];
                                        return (
                                            <div
                                                key={grp.key}
                                                style={{
                                                    flexShrink: 0,
                                                    border: `1px solid ${activeInGroup > 0 ? 'var(--color-accent)' : 'var(--color-border)'}`,
                                                    borderRadius: 10,
                                                    background: 'var(--color-bg-tertiary)',
                                                    overflow: 'hidden',
                                                }}
                                            >
                                                <div
                                                    role="button"
                                                    tabIndex={0}
                                                    onClick={() =>
                                                        setExpandedGroups((prev) => ({
                                                            ...prev,
                                                            [grp.key]: !prev[grp.key],
                                                        }))
                                                    }
                                                    onKeyDown={(e) => {
                                                        if (e.key === 'Enter' || e.key === ' ') {
                                                            e.preventDefault();
                                                            setExpandedGroups((prev) => ({
                                                                ...prev,
                                                                [grp.key]: !prev[grp.key],
                                                            }));
                                                        }
                                                    }}
                                                    style={{
                                                        display: 'flex',
                                                        alignItems: 'center',
                                                        justifyContent: 'space-between',
                                                        gap: 12,
                                                        padding: '12px 14px',
                                                        cursor: 'pointer',
                                                        background: activeInGroup > 0 ? 'var(--color-accent-glow)' : 'var(--color-bg-secondary)',
                                                    }}
                                                >
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                                                        <span style={{ flexShrink: 0, display: 'inline-flex', color: 'var(--color-text-secondary)' }}>
                                                            {isExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                                                        </span>
                                                        <div style={{ minWidth: 0 }}>
                                                            <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--color-text-primary)', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', lineHeight: 1.35 }}>
                                                                <span>{grp.label}</span>
                                                                <span style={{
                                                                    fontSize: 10.5,
                                                                    fontWeight: 700,
                                                                    padding: '1px 7px',
                                                                    borderRadius: 999,
                                                                    background: activeInGroup > 0 ? 'var(--color-accent)' : 'var(--color-bg-tertiary)',
                                                                    color: activeInGroup > 0 ? '#0a0a0b' : 'var(--color-text-muted)',
                                                                }}>
                                                                    {activeInGroup} / {groupItems.length}
                                                                </span>
                                                            </div>
                                                            <div style={{ fontSize: 11, color: 'var(--color-text-muted)', lineHeight: 1.35, marginTop: 2 }}>
                                                                {grp.description}
                                                            </div>
                                                        </div>
                                                    </div>

                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                                                        <button
                                                            type="button"
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                setGroupPermissions(grp.key, true);
                                                                setExpandedGroups((prev) => ({ ...prev, [grp.key]: true }));
                                                            }}
                                                            style={{
                                                                fontSize: 11,
                                                                fontWeight: 700,
                                                                padding: '5px 10px',
                                                                borderRadius: 6,
                                                                border: '1px solid var(--color-border)',
                                                                background: 'var(--color-bg-secondary)',
                                                                color: 'var(--color-text-primary)',
                                                                cursor: 'pointer',
                                                            }}
                                                        >
                                                            Select All
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                setGroupPermissions(grp.key, false);
                                                            }}
                                                            style={{
                                                                fontSize: 11,
                                                                fontWeight: 600,
                                                                padding: '5px 10px',
                                                                borderRadius: 6,
                                                                border: '1px solid var(--color-border)',
                                                                background: 'var(--color-bg-secondary)',
                                                                color: 'var(--color-text-secondary)',
                                                                cursor: 'pointer',
                                                            }}
                                                        >
                                                            Clear
                                                        </button>
                                                    </div>
                                                </div>

                                                {isExpanded && (
                                                    <div style={{
                                                        display: 'grid',
                                                        gridTemplateColumns: 'repeat(auto-fill, minmax(235px, 1fr))',
                                                        gap: 10,
                                                        padding: 12,
                                                        alignItems: 'stretch',
                                                        borderTop: '1px solid var(--color-border)',
                                                    }}>
                                                        {groupItems.map((perm) => {
                                                            const checked = permissions.includes(perm.key);
                                                            return (
                                                                <label
                                                                    key={perm.key}
                                                                    style={{
                                                                        boxSizing: 'border-box',
                                                                        display: 'flex',
                                                                        alignItems: 'flex-start',
                                                                        gap: 8,
                                                                        padding: '10px 11px',
                                                                        borderRadius: 8,
                                                                        border: `1px solid ${
                                                                            checked
                                                                                ? perm.superControl
                                                                                    ? 'var(--color-danger-text)'
                                                                                    : 'var(--color-accent)'
                                                                                : 'var(--color-border)'
                                                                        }`,
                                                                        background: checked
                                                                            ? perm.superControl
                                                                                ? 'var(--color-danger-bg)'
                                                                                : 'var(--color-accent-glow)'
                                                                            : 'var(--color-bg-secondary)',
                                                                        cursor: 'pointer',
                                                                    }}
                                                                >
                                                                    <input
                                                                        type="checkbox"
                                                                        checked={checked}
                                                                        onChange={() => togglePermission(perm.key)}
                                                                        style={{ marginTop: 3, flexShrink: 0, accentColor: 'var(--color-accent)' }}
                                                                    />
                                                                    <div style={{ flex: 1, minWidth: 0 }}>
                                                                        <div style={{
                                                                            fontSize: 12,
                                                                            fontWeight: 700,
                                                                            lineHeight: 1.35,
                                                                            color: perm.sensitive ? 'var(--color-danger-text)' : 'var(--color-text-primary)',
                                                                            display: 'flex',
                                                                            alignItems: 'center',
                                                                            gap: 6,
                                                                            flexWrap: 'wrap',
                                                                        }}>
                                                                            <span>{perm.label}</span>
                                                                            {perm.superControl && (
                                                                                <span style={{
                                                                                    display: 'inline-flex',
                                                                                    alignItems: 'center',
                                                                                    gap: 3,
                                                                                    fontSize: 9.5,
                                                                                    fontWeight: 800,
                                                                                    padding: '1px 5px',
                                                                                    borderRadius: 4,
                                                                                    background: 'var(--color-danger-bg)',
                                                                                    color: 'var(--color-danger-text)',
                                                                                    border: '1px solid var(--color-danger-text)',
                                                                                }}>
                                                                                    <Lock size={9} /> SUPER
                                                                                </span>
                                                                            )}
                                                                        </div>
                                                                        <div style={{ fontSize: 11, color: 'var(--color-text-muted)', marginTop: 3, lineHeight: 1.35 }}>
                                                                            {perm.description}
                                                                        </div>
                                                                    </div>
                                                                </label>
                                                            );
                                                        })}
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>

                            {modalMode === 'create' && (
                                <div style={{
                                    background: 'var(--color-info-bg)',
                                    border: '1px solid var(--color-border)',
                                    borderRadius: 8,
                                    padding: '10px 12px',
                                    fontSize: 12,
                                    color: 'var(--color-info-text)',
                                }}>
                                    Username is automatically generated from Employee Name and a random <strong>6-digit password</strong> will be created and displayed right after saving. The employee can optionally change it later inside Staff OMS.
                                </div>
                            )}

                            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 6 }}>
                                <button
                                    type="button"
                                    onClick={() => setModalMode(null)}
                                    style={actionButtonStyle}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={saving}
                                    style={{
                                        padding: '9px 18px',
                                        borderRadius: 'var(--radius-md)',
                                        border: 'none',
                                        background: 'var(--gradient-accent)',
                                        color: '#0a0a0b',
                                        fontWeight: 700,
                                        fontSize: 13,
                                        cursor: saving ? 'wait' : 'pointer',
                                    }}
                                >
                                    {saving ? 'Saving...' : modalMode === 'create' ? 'Create Employee & Generate Password' : 'Save Changes'}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* One-Time Credentials Modal */}
            {revealedCreds && (
                <div style={modalBackdropStyle}>
                    <div style={{ ...modalCardStyle, maxWidth: 460 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                            <h2 style={{ fontSize: 18, fontWeight: 800, color: 'var(--color-success-text)', margin: 0 }}>
                                {revealedCreds.title}
                            </h2>
                            <button type="button" onClick={() => setRevealedCreds(null)} style={iconCloseStyle}>
                                <X size={18} />
                            </button>
                        </div>

                        <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 16 }}>
                            Share these login credentials with <strong>{revealedCreds.employeeName}</strong>. For security, this 6-digit password is shown once (you can reset it anytime).
                        </p>

                        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                            {[
                                { label: 'Username', value: revealedCreds.username },
                                { label: '6-Digit Password', value: revealedCreds.password },
                                { label: 'Staff OMS Login', value: staffOmsLoginUrl },
                            ].map((item) => (
                                <div
                                    key={item.label}
                                    style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'space-between',
                                        gap: 10,
                                        padding: '10px 12px',
                                        borderRadius: 8,
                                        background: 'var(--color-bg-tertiary)',
                                        border: '1px solid var(--color-border)',
                                    }}
                                >
                                    <div>
                                        <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>{item.label}</div>
                                        <div style={{ fontSize: 14, fontWeight: 800, fontFamily: 'monospace', color: 'var(--color-text-primary)' }}>
                                            {item.value}
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => void copyText(item.label, item.value)}
                                        style={actionButtonStyle}
                                    >
                                        {copiedField === item.label ? <Check size={13} /> : <Copy size={13} />}
                                        {copiedField === item.label ? 'Copied' : 'Copy'}
                                    </button>
                                </div>
                            ))}
                        </div>

                        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 18 }}>
                            <button
                                type="button"
                                onClick={() => setRevealedCreds(null)}
                                style={{
                                    padding: '9px 18px',
                                    borderRadius: 'var(--radius-md)',
                                    border: 'none',
                                    background: 'var(--gradient-accent)',
                                    color: '#0a0a0b',
                                    fontWeight: 700,
                                    fontSize: 13,
                                    cursor: 'pointer',
                                }}
                            >
                                Done
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}

const actionButtonStyle: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    padding: '7px 12px',
    borderRadius: 'var(--radius-md)',
    border: '1px solid var(--color-border)',
    background: 'var(--color-bg-tertiary)',
    color: 'var(--color-text-primary)',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
};

const modalBackdropStyle: React.CSSProperties = {
    position: 'fixed',
    inset: 0,
    background: 'rgba(0,0,0,0.65)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 80,
    padding: 16,
};

const modalCardStyle: React.CSSProperties = {
    width: '100%',
    maxWidth: 880,
    maxHeight: '90vh',
    overflowY: 'auto',
    background: 'var(--color-bg-secondary)',
    border: '1px solid var(--color-border)',
    borderRadius: 'var(--radius-lg)',
    padding: 24,
    boxShadow: 'var(--shadow-lg)',
};

const iconCloseStyle: React.CSSProperties = {
    background: 'none',
    border: 'none',
    color: 'var(--color-text-muted)',
    cursor: 'pointer',
    padding: 4,
};

const labelStyle: React.CSSProperties = {
    display: 'block',
    fontSize: 12,
    fontWeight: 700,
    color: 'var(--color-text-secondary)',
    marginBottom: 6,
};

const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '9px 12px',
    borderRadius: 8,
    border: '1px solid var(--color-border)',
    background: 'var(--color-bg-tertiary)',
    color: 'var(--color-text-primary)',
    fontSize: 13,
    outline: 'none',
};
