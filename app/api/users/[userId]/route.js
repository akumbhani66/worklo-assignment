const { NextResponse } = require('next/server');
const { createApiSupabaseClient, createAdminSupabaseClient } = require('@/lib/supabase-server');
const { requireAuthAndPermission, handleGuardError } = require('@/lib/server-guards');
const { Permission } = require('@/lib/permissions');
const { checkDemoModeForDestructiveAction } = require('@/lib/api-demo-guard');
const { logger } = require('@/lib/debug-logger');
const { isValidUUID } = require('@/lib/validation-helpers');

/**
 * DELETE /api/users/[userId]
 * Soft-remove a user by setting user_roles.removed_at.
 * Does NOT delete the user_profiles row.
 */
async function DELETE(request, { params }) {
  try {
    const blocked = checkDemoModeForDestructiveAction('remove_user');
    if (blocked) return blocked;

    const { userId } = await params;

    if (!isValidUUID(userId)) {
      return NextResponse.json({ error: 'Invalid user ID format' }, { status: 400 });
    }

    const actor = await requireAuthAndPermission(Permission.MANAGE_USERS, {}, request);

    const supabase = createApiSupabaseClient(request);
    const adminClient = createAdminSupabaseClient();
    if (!supabase || !adminClient) {
      return NextResponse.json({ error: 'Supabase not configured' }, { status: 500 });
    }

    if (userId === actor.id) {
      return NextResponse.json({ error: 'You cannot remove your own account' }, { status: 400 });
    }

    const { data: targetUser, error: userError } = await supabase
      .from('user_profiles')
      .select('id, name, email, is_superadmin')
      .eq('id', userId)
      .single();

    if (userError || !targetUser) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    if (targetUser.is_superadmin) {
      return NextResponse.json({ error: 'Cannot remove a superadmin user' }, { status: 403 });
    }

    // Soft-remove all active role assignments — keep the profile intact
    const { data: updatedRoles, error: updateError } = await adminClient
      .from('user_roles')
      .update({ removed_at: new Date().toISOString() })
      .eq('user_id', userId)
      .is('removed_at', null)
      .select('id');

    if (updateError) {
      logger.error('Error soft-removing user roles', { userId, action: 'softRemoveUser' }, updateError);
      return NextResponse.json({ error: 'Failed to remove user' }, { status: 500 });
    }

    logger.info('User soft-removed via user_roles.removed_at', {
      action: 'softRemoveUser',
      userId,
      userName: targetUser.name,
      rolesRemoved: updatedRoles?.length ?? 0,
      removedBy: actor.id,
    });

    return NextResponse.json({
      success: true,
      rolesRemoved: updatedRoles?.length ?? 0,
    });
  } catch (error) {
    return handleGuardError(error);
  }
}

exports.DELETE = DELETE;
