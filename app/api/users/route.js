const { NextResponse } = require('next/server');
const { createApiSupabaseClient } = require('@/lib/supabase-server');
const { requireAuthAndPermission, handleGuardError } = require('@/lib/server-guards');
const { Permission } = require('@/lib/permissions');
const { logger } = require('@/lib/debug-logger');

/**
 * GET /api/users
 * List user profiles with active roles. Supports server-side search via ?q=
 */
async function GET(request) {
  try {
    await requireAuthAndPermission(Permission.MANAGE_USERS, {}, request);

    const supabase = createApiSupabaseClient(request);
    if (!supabase) {
      logger.error('Supabase not configured', { action: 'getUsers' });
      return NextResponse.json({ error: 'Supabase not configured' }, { status: 500 });
    }

    const { searchParams } = new URL(request.url);
    const q = (searchParams.get('q') || '').trim();

    let query = supabase
      .from('user_profiles')
      .select(
        `
        id,
        name,
        email,
        image,
        user_roles!user_id(
          id,
          removed_at,
          roles!role_id(
            id,
            name,
            department_id,
            departments(
              id,
              name
            )
          )
        )
      `,
      )
      .order('name');

    // Server-side search on name and email (not client-side filtering)
    if (q) {
      const escaped = q.replace(/%/g, '\\%').replace(/_/g, '\\_');
      query = query.or(`name.ilike.%${escaped}%,email.ilike.%${escaped}%`);
    }

    const { data: users, error } = await query;

    if (error) {
      logger.error('Error fetching users', { action: 'getUsers' }, error);
      return NextResponse.json({ error: 'Failed to fetch users' }, { status: 500 });
    }

    // Only expose active role assignments (removed_at IS NULL).
    // Soft-removed users (no active roles) are omitted so they leave the Users table.
    const normalized = (users || [])
      .map((user) => ({
        ...user,
        user_roles: (user.user_roles || []).filter((ur) => ur.removed_at == null),
      }))
      .filter((user) => user.user_roles.length > 0);

    return NextResponse.json({ users: normalized });
  } catch (error) {
    return handleGuardError(error);
  }
}

exports.GET = GET;
