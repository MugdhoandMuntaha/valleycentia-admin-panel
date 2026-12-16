import { type AuthOptions } from 'next-auth';
import CredentialsProvider from 'next-auth/providers/credentials';
import connectToDatabase from '@/lib/mongodb';
import User from '@/lib/models/User';
import { isUserAdmin } from '@/lib/authUtils';
import { hasAdminPanelAccess, sanitizeStaffPermissions } from '@/lib/staffPermissions';

export const authOptions: AuthOptions = {
    providers: [
        // Email or Username + Password
        CredentialsProvider({
            name: 'credentials',
            credentials: {
                email: { label: 'Username or Email', type: 'text' },
                password: { label: 'Password', type: 'password' },
            },
            async authorize(credentials) {
                const rawIdentifier = credentials?.email?.trim().toLowerCase() || '';
                const identifier = rawIdentifier.replace(/^@/, '');
                if (!identifier || !credentials?.password) {
                    throw new Error('Please enter username or email and password');
                }

                await connectToDatabase();

                // Need to explicitly select password since it's excluded by default
                const query = identifier.includes('@') ? { email: identifier } : { username: identifier };
                const user = await User.findOne(query).select('+password');

                if (!user) {
                    throw new Error('No account found with that username or email');
                }

                if (user.status === 'suspended') {
                    throw new Error('This account has been suspended.');
                }

                const isFullAdmin = isUserAdmin({ userId: user._id.toString(), email: user.email, role: user.role });
                const userRole = (user.role || 'customer').toLowerCase();
                const isAuthorizedStaff = userRole === 'staff' && hasAdminPanelAccess(user.permissions);

                if (!isFullAdmin && !isAuthorizedStaff) {
                    throw new Error('Access denied. You do not have permission to access this panel.');
                }

                if (!user.password) {
                    throw new Error('This account uses Google sign-in. Please use Google to log in.');
                }

                const isValid = await user.comparePassword(credentials.password);
                if (!isValid) {
                    throw new Error('Invalid password');
                }

                return {
                    id: user._id.toString(),
                    email: user.email,
                    name: user.fullName || user.displayName || user.username || user.email,
                    image: user.avatarUrl,
                };
            },
        }),
    ],

    session: {
        strategy: 'jwt' as const,
        maxAge: 30 * 24 * 60 * 60, // 30 days
    },

    pages: {
        signIn: '/auth',
        error: '/auth',
    },

    cookies: {
        sessionToken: {
            name: `${process.env.NEXTAUTH_URL?.startsWith('https://') ? '__Secure-' : ''}vc-admin.session-token`,
            options: {
                httpOnly: true,
                sameSite: 'lax',
                path: '/',
                secure: Boolean(process.env.NEXTAUTH_URL?.startsWith('https://')),
            },
        },
        callbackUrl: {
            name: `${process.env.NEXTAUTH_URL?.startsWith('https://') ? '__Secure-' : ''}vc-admin.callback-url`,
            options: {
                sameSite: 'lax',
                path: '/',
                secure: Boolean(process.env.NEXTAUTH_URL?.startsWith('https://')),
            },
        },
        csrfToken: {
            name: `${process.env.NEXTAUTH_URL?.startsWith('https://') ? '__Host-' : ''}vc-admin.csrf-token`,
            options: {
                httpOnly: true,
                sameSite: 'lax',
                path: '/',
                secure: Boolean(process.env.NEXTAUTH_URL?.startsWith('https://')),
            },
        },
        pkceCodeVerifier: {
            name: `${process.env.NEXTAUTH_URL?.startsWith('https://') ? '__Secure-' : ''}vc-admin.pkce.code_verifier`,
            options: {
                httpOnly: true,
                sameSite: 'lax',
                path: '/',
                secure: Boolean(process.env.NEXTAUTH_URL?.startsWith('https://')),
            },
        },
        state: {
            name: `${process.env.NEXTAUTH_URL?.startsWith('https://') ? '__Secure-' : ''}vc-admin.state`,
            options: {
                httpOnly: true,
                sameSite: 'lax',
                path: '/',
                secure: Boolean(process.env.NEXTAUTH_URL?.startsWith('https://')),
            },
        },
        nonce: {
            name: `${process.env.NEXTAUTH_URL?.startsWith('https://') ? '__Secure-' : ''}vc-admin.nonce`,
            options: {
                httpOnly: true,
                sameSite: 'lax',
                path: '/',
                secure: Boolean(process.env.NEXTAUTH_URL?.startsWith('https://')),
            },
        },
    },

    callbacks: {
        async signIn({ user, account }) {
            if (account?.provider === 'google') {
                const email = user.email?.trim().toLowerCase();
                if (!email) return false;

                await connectToDatabase();

                const existingUser = await User.findOne({ email });
                if (!existingUser || existingUser.status === 'suspended') {
                    return false;
                }

                const isFullAdmin = isUserAdmin({ userId: existingUser._id.toString(), email: existingUser.email, role: existingUser.role });
                const isAuthorizedStaff = (existingUser.role || '').toLowerCase() === 'staff' && hasAdminPanelAccess(existingUser.permissions);
                if (!isFullAdmin && !isAuthorizedStaff) {
                    return false;
                }

                user.id = existingUser._id.toString();
                // Update avatar if changed
                if (user.image && user.image !== existingUser.avatarUrl) {
                    existingUser.avatarUrl = user.image;
                    await existingUser.save();
                }
            }
            return true;
        },

        async jwt({ token, user, trigger }) {
            // On initial sign-in, attach user data
            if (user) {
                await connectToDatabase();
                const dbUser = await User.findOne({ email: user.email?.trim().toLowerCase() }).select('_id').lean();
                if (dbUser) {
                    token.userId = dbUser._id.toString();
                } else {
                    token.userId = user.id;
                }
            }

            // Fetch role/status/permissions from database (always refresh live for staff/revoked accounts)
            if (token.userId && (!token.role || trigger === 'update' || token.role === 'staff' || token.role === 'revoked')) {
                await connectToDatabase();
                const dbUser = await User.findById(token.userId)
                    .select('role status permissions username employeeProfile fullName displayName avatarUrl createdAt')
                    .lean();
                if (!dbUser || dbUser.status === 'suspended') {
                    token.role = 'suspended';
                    token.permissions = [];
                } else {
                    const normalizedRole = (dbUser.role || 'customer').toLowerCase();
                    if (normalizedRole === 'staff') {
                        const cleanPerms = sanitizeStaffPermissions(dbUser.permissions);
                        if (!hasAdminPanelAccess(cleanPerms)) {
                            token.role = 'revoked';
                            token.permissions = [];
                        } else {
                            token.role = 'staff';
                            token.permissions = cleanPerms;
                        }
                    } else {
                        token.role = normalizedRole;
                        token.permissions = [];
                    }
                    token.username = dbUser.username || null;
                    token.post = dbUser.employeeProfile?.post || null;
                    token.fullName = dbUser.fullName;
                    token.displayName = dbUser.displayName;
                    token.avatarUrl = dbUser.avatarUrl;
                    token.createdAt = dbUser.createdAt ? dbUser.createdAt.toISOString() : null;
                }
            }

            return token;
        },

        async session({ session, token }) {
            if (session.user) {
                (session.user as Record<string, unknown>).id = token.userId as string;
                (session.user as Record<string, unknown>).role = (token.role as string) || 'customer';
                (session.user as Record<string, unknown>).permissions = Array.isArray(token.permissions) ? token.permissions : [];
                (session.user as Record<string, unknown>).username = token.username || null;
                (session.user as Record<string, unknown>).post = token.post || null;
                (session.user as Record<string, unknown>).fullName = token.fullName || null;
                (session.user as Record<string, unknown>).displayName = token.displayName || null;
                (session.user as Record<string, unknown>).avatarUrl = token.avatarUrl || null;
                (session.user as Record<string, unknown>).createdAt = token.createdAt || null;
            }
            return session;
        },
    },

    secret: process.env.NEXTAUTH_SECRET,
};
