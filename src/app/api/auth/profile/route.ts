import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import connectToDatabase from '@/lib/mongodb';
import User from '@/lib/models/User';
import { sanitizeNoSql } from '@/lib/sanitize';

export async function PATCH(req: NextRequest) {
    try {
        const session = await getServerSession(authOptions);
        if (!session?.user) {
            return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
        }

        const userId = (session.user as Record<string, unknown>).id as string;
        const rawUpdates = await req.json();
        const updates = sanitizeNoSql(rawUpdates) as Record<string, unknown>;

        if (!updates || typeof updates !== 'object') {
            return NextResponse.json({ error: 'Invalid request payload' }, { status: 400 });
        }

        await connectToDatabase();

        const user = await User.findById(userId);
        if (!user) {
            return NextResponse.json({ error: 'User not found' }, { status: 404 });
        }
        if (user.status === 'suspended') {
            return NextResponse.json({ error: 'Account suspended' }, { status: 403 });
        }

        const stringFields: Array<[string, 'fullName' | 'displayName' | 'phone' | 'avatarUrl' | 'dateOfBirth' | 'gender']> = [
            ['full_name', 'fullName'],
            ['display_name', 'displayName'],
            ['phone', 'phone'],
            ['avatar_url', 'avatarUrl'],
            ['date_of_birth', 'dateOfBirth'],
            ['gender', 'gender'],
        ];

        for (const [payloadKey, modelKey] of stringFields) {
            const val = updates[payloadKey];
            if (val !== undefined) {
                if (val !== null && typeof val !== 'string') {
                    return NextResponse.json({ error: `Invalid value for ${payloadKey}` }, { status: 400 });
                }
                (user as unknown as Record<string, unknown>)[modelKey] = typeof val === 'string' ? val.trim() : null;
            }
        }

        // Apply password update if provided
        if (updates.password !== undefined) {
            if (typeof updates.password !== 'string' || updates.password.length < 8 || updates.password.length > 128) {
                return NextResponse.json(
                    { error: 'Password must be a string between 8 and 128 characters' },
                    { status: 400 }
                );
            }
            user.password = updates.password;
        }

        await user.save();

        return NextResponse.json({ success: true });
    } catch (err) {
        console.error('Profile update error:', err);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

export async function GET() {
    try {
        const session = await getServerSession(authOptions);
        if (!session?.user) {
            return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
        }

        const userId = (session.user as Record<string, unknown>).id as string;

        await connectToDatabase();
        const user = await User.findById(userId).lean();

        if (!user) {
            return NextResponse.json({ error: 'User not found' }, { status: 404 });
        }
        if (user.status === 'suspended') {
            return NextResponse.json({ error: 'Account suspended' }, { status: 403 });
        }

        return NextResponse.json({
            profile: {
                full_name: user.fullName,
                display_name: user.displayName,
                phone: user.phone,
                avatar_url: user.avatarUrl,
                date_of_birth: user.dateOfBirth,
                gender: user.gender,
                role: user.role,
            },
        });
    } catch (err) {
        console.error('Profile fetch error:', err);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
