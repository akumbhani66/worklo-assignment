const { NextRequest, NextResponse } = require('next/server');
const { createApiSupabaseClient } = require('@/lib/supabase-server');
const { requireAuthAndPermission, handleGuardError } = require('@/lib/server-guards');
const { Permission } = require('@/lib/permissions');
const { checkDemoModeForDestructiveAction } = require('@/lib/api-demo-guard');
const { accountService } = require('@/lib/account-service');
const { logger } = require('@/lib/debug-logger');
const { isValidUUID } = require('@/lib/validation-helpers');
/**
 * DELETE /api/accounts/[accountId]/members/[userId]
 * Soft-remove a user from an account
 */
async function DELETE(request, { params }) {
  try {
    // Block in demo mode
    const blocked = checkDemoModeForDestructiveAction('remove_account_member');
    if (blocked) return blocked;

    const { accountId, userId } = await params;

    if (!isValidUUID(accountId) || !isValidUUID(userId)) {
      return NextResponse.json({ error: 'Invalid ID format' }, { status: 400 });
    }

    // Require permission to remove users from accounts (with account context)
    await requireAuthAndPermission(Permission.MANAGE_USERS_IN_ACCOUNTS, { accountId }, request);

    const supabase = createApiSupabaseClient(request);
    if (!supabase) {
      return NextResponse.json({ error: 'Supabase client not available' }, { status: 500 });
    }

    // Membership is soft-removed, never deleted - the service stamps removed_at and skips rows
    // already removed so a repeat call cannot overwrite the original timestamp
    const removed = await accountService.removeAccountMember(accountId, userId, supabase);

    if (!removed) {
      return NextResponse.json({ error: 'Failed to remove user from account' }, { status: 500 });
    }

    return NextResponse.json({ success: true, message: 'User removed from account successfully' });
  } catch (error) {
    logger.error('Error in DELETE /api/accounts/[accountId]/members/[userId]', {}, error);
    return handleGuardError(error);
  }
}

// CommonJS exports
exports.DELETE = DELETE;
