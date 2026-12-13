import { type AuthOptions } from 'next-auth';
import CredentialsProvider from 'next-auth/providers/credentials';
import connectToDatabase from '@/lib/mongodb';
import User from '@/lib/models/User';
import { isUserAdmin } from '@/lib/authUtils';

export const authOptions: AuthOptions = {
    providers: [
        // Email + Password
        CredentialsProvider({
            name: 'credentials',
            credentials: {
                email: { label: 'Email', type: 'email' },
                password: { label: 'Password', type: 'password' },
            },
            async authorize(credentials) {
                const normalizedEmail = credentials?.email?.trim().toLowerCase();
                if (!normalizedEmail || !credentials?.password) {
                    throw new Error('Please enter email and password');
                }

                await connectToDatabase();

                // Need to explicitly select password since it's excluded by default
                const user = await User.findOne({ email: normalizedEmail }).select('+password');

                if (!user) {
                    throw new Error('No account found with this email');
                }

                if (user.status === 'suspended') {
                    throw new Error('This account has been suspended.');
                }

                if (!isUserAdmin({ userId: user._id.toString(), email: user.email, role: user.role })) {
                    throw new Error('Access denied. Only administrators can access this panel.');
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
                    name: user.fullName || user.displayName || user.email,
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

                if (!isUserAdmin({ userId: existingUser._id.toString(), email: existingUser.email, role: existingUser.role })) {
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

            // Fetch role/status from database (cached in token, refreshed on update trigger)
            if (token.userId && (!token.role || trigger === 'update')) {
                await connectToDatabase();
                const dbUser = await User.findById(token.userId).select('role status fullName displayName avatarUrl createdAt').lean();
                if (!dbUser || dbUser.status === 'suspended') {
                    token.role = 'suspended';
                } else {
                    token.role = (dbUser.role || 'customer').toLowerCase();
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
