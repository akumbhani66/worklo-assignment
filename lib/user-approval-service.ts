/**
 * User Approval Service
 * Manages the sign-up review queue backed by pending_user_approvals. A review flips the
 * status of an existing row in place, so both the request history and the user_profiles
 * record outlive the decision.
 */
import type { AppSupabaseClient } from './supabase';
import { createClientSupabase } from './supabase';
import { logger } from './debug-logger';

/**
 * A user awaiting review, flattened from their approval row plus their profile.
 * `id` is the user's id, not the approval row's: the admin UI hands it straight back
 * to approveUser/rejectUser.
 */
export interface PendingUser {
  id: string;
  name: string;
  email: string;
  image: string | null;
  bio: string | null;
  skills: string[] | null;
  approval_requested_at: string;
}

export interface ApprovalStats {
  total_pending: number;
  total_approved: number;
  total_rejected: number;
  pending_by_date: Record<string, number>;
}

export interface BulkApprovalResult {
  successful: string[];
  failed: string[];
}

class UserApprovalService {
  /**
   * List the users whose approval request has not been decided yet
   * @param supabaseClient - Optional authenticated Supabase client (REQUIRED for server-side)
   * @returns Pending users, oldest request first, or an empty array if the query fails
   */
  async getPendingUsers(supabaseClient?: AppSupabaseClient | null): Promise<PendingUser[]> {
    const supabase = supabaseClient || createClientSupabase();
    if (!supabase) return [];

    const { data, error } = await supabase
      .from('pending_user_approvals')
      .select(
        `
        created_at,
        user_profiles!user_id (
          id,
          name,
          email,
          image,
          bio,
          skills
        )
      `,
      )
      .eq('status', 'pending')
      .order('created_at', { ascending: true });

    if (error) {
      logger.error('Error fetching pending users', {}, error);
      return [];
    }

    const users: PendingUser[] = [];

    for (const row of data || []) {
      // PostgREST sends the embed back as an object, but the generated types call it an array
      const profile = Array.isArray(row.user_profiles) ? row.user_profiles[0] : row.user_profiles;
      if (!profile) continue;

      users.push({
        id: profile.id,
        name: profile.name,
        email: profile.email,
        image: profile.image,
        bio: profile.bio,
        skills: profile.skills,
        // No approval_requested_at column exists; the row is created when the user asks
        approval_requested_at: row.created_at,
      });
    }

    return users;
  }

  /**
   * Summarise the approval queue for the admin dashboard
   * @param supabaseClient - Optional authenticated Supabase client (REQUIRED for server-side)
   * @returns Totals per status plus a count of outstanding requests per calendar day
   */
  async getApprovalStats(supabaseClient?: AppSupabaseClient | null): Promise<ApprovalStats> {
    const stats: ApprovalStats = {
      total_pending: 0,
      total_approved: 0,
      total_rejected: 0,
      pending_by_date: {},
    };

    const supabase = supabaseClient || createClientSupabase();
    if (!supabase) return stats;

    const { data, error } = await supabase
      .from('pending_user_approvals')
      .select('status, created_at');

    if (error) {
      logger.error('Error fetching approval stats', {}, error);
      return stats;
    }

    for (const row of data || []) {
      if (row.status === 'approved') {
        stats.total_approved += 1;
      } else if (row.status === 'rejected') {
        stats.total_rejected += 1;
      } else if (row.status === 'pending') {
        stats.total_pending += 1;

        const requestedOn = String(row.created_at || '').split('T')[0];
        if (requestedOn) {
          stats.pending_by_date[requestedOn] = (stats.pending_by_date[requestedOn] || 0) + 1;
        }
      }
    }

    return stats;
  }

  /**
   * Approve a user's outstanding request
   * @param userId - User being reviewed
   * @param approverId - Reviewer recorded on the approval row
   * @param reason - Optional justification, logged only
   * @param supabaseClient - Optional authenticated Supabase client (REQUIRED for server-side)
   * @returns true when a pending request was moved to approved
   */
  async approveUser(
    userId: string,
    approverId: string,
    reason?: string,
    supabaseClient?: AppSupabaseClient | null,
  ): Promise<boolean> {
    return this.recordDecision(userId, approverId, 'approved', reason, supabaseClient);
  }

  /**
   * Reject a user's outstanding request
   * @param userId - User being reviewed
   * @param approverId - Reviewer recorded on the approval row
   * @param reason - Optional justification, logged only
   * @param supabaseClient - Optional authenticated Supabase client (REQUIRED for server-side)
   * @returns true when a pending request was moved to rejected
   */
  async rejectUser(
    userId: string,
    approverId: string,
    reason?: string,
    supabaseClient?: AppSupabaseClient | null,
  ): Promise<boolean> {
    return this.recordDecision(userId, approverId, 'rejected', reason, supabaseClient);
  }

  /**
   * Approve several users in one pass
   * @param userIds - Users to approve
   * @param approverId - Reviewer recorded on each approval row
   * @param reason - Optional justification, logged only
   * @param supabaseClient - Optional authenticated Supabase client (REQUIRED for server-side)
   * @returns The user ids that were approved, split from the ones that were not
   */
  async bulkApproveUsers(
    userIds: string[],
    approverId: string,
    reason?: string,
    supabaseClient?: AppSupabaseClient | null,
  ): Promise<BulkApprovalResult> {
    const outcomes = await Promise.all(
      userIds.map((userId) => this.approveUser(userId, approverId, reason, supabaseClient)),
    );

    const successful = userIds.filter((_, index) => outcomes[index]);
    const failed = userIds.filter((_, index) => !outcomes[index]);

    logger.info('Bulk approval finished', {
      approverId,
      successful: successful.length,
      failed: failed.length,
    });

    return { successful, failed };
  }

  /**
   * Check whether a user has been cleared to use the app
   * @param userId - User to check
   * @param supabaseClient - Optional authenticated Supabase client (REQUIRED for server-side)
   * @returns true only if an approved request exists for the user
   */
  async isUserApproved(
    userId: string,
    supabaseClient?: AppSupabaseClient | null,
  ): Promise<boolean> {
    const supabase = supabaseClient || createClientSupabase();
    if (!supabase) return false;

    const { data, error } = await supabase
      .from('pending_user_approvals')
      .select('id')
      .eq('user_id', userId)
      .eq('status', 'approved')
      .limit(1)
      .maybeSingle();

    if (error) {
      logger.error('Error checking user approval status', { userId }, error);
      return false;
    }

    return !!data;
  }

  /**
   * Check whether a user is still waiting on a decision
   * @param userId - User to check
   * @param supabaseClient - Optional authenticated Supabase client (REQUIRED for server-side)
   * @returns true only if an undecided request exists for the user
   */
  async hasPendingRequest(
    userId: string,
    supabaseClient?: AppSupabaseClient | null,
  ): Promise<boolean> {
    const supabase = supabaseClient || createClientSupabase();
    if (!supabase) return false;

    const { data, error } = await supabase
      .from('pending_user_approvals')
      .select('id')
      .eq('user_id', userId)
      .eq('status', 'pending')
      .limit(1)
      .maybeSingle();

    if (error) {
      logger.error('Error checking for a pending approval request', { userId }, error);
      return false;
    }

    return !!data;
  }

  /**
   * Put a user into the approval queue
   * @param userId - User asking to be reviewed
   * @param supabaseClient - Optional authenticated Supabase client (REQUIRED for server-side)
   * @returns true if the user now has a pending request, including when one already existed
   */
  async requestApproval(
    userId: string,
    supabaseClient?: AppSupabaseClient | null,
  ): Promise<boolean> {
    const supabase = supabaseClient || createClientSupabase();
    if (!supabase) return false;

    const { data: existing, error: lookupError } = await supabase
      .from('pending_user_approvals')
      .select('id')
      .eq('user_id', userId)
      .eq('status', 'pending')
      .limit(1)
      .maybeSingle();

    if (lookupError) {
      logger.error('Error checking for an existing approval request', { userId }, lookupError);
      return false;
    }

    if (existing) {
      logger.debug('Approval already requested, nothing to do', { userId });
      return true;
    }

    const { error } = await supabase
      .from('pending_user_approvals')
      .insert({ user_id: userId, status: 'pending' });

    if (error) {
      logger.error('Error creating approval request', { userId }, error);
      return false;
    }

    logger.info('Approval requested', { userId });
    return true;
  }

  /**
   * Stamp a reviewer's decision onto a user's pending approval row
   * @param userId - User being reviewed
   * @param approverId - Reviewer recorded on the approval row
   * @param status - Decision to store
   * @param reason - Optional justification, logged only
   * @param supabaseClient - Optional authenticated Supabase client (REQUIRED for server-side)
   * @returns true when a pending row was found and updated
   */
  private async recordDecision(
    userId: string,
    approverId: string,
    status: 'approved' | 'rejected',
    reason?: string,
    supabaseClient?: AppSupabaseClient | null,
  ): Promise<boolean> {
    const supabase = supabaseClient || createClientSupabase();
    if (!supabase) return false;

    // Matching on status too keeps a second reviewer (or a double click) from overwriting
    // the decision and the reviewed_by that are already on the row
    const { data, error } = await supabase
      .from('pending_user_approvals')
      .update({
        status,
        reviewed_by: approverId,
        reviewed_at: new Date().toISOString(),
      })
      .eq('user_id', userId)
      .eq('status', 'pending')
      .select('id');

    if (error) {
      logger.error('Error recording approval decision', { userId, approverId, status }, error);
      return false;
    }

    if (!data || data.length === 0) {
      logger.info('No pending approval to review', { userId, status });
      return false;
    }

    // The table has no column for the reason, so it survives only in the log
    logger.info('Approval decision recorded', { userId, approverId, status, reason });
    return true;
  }
}

export const userApprovalService = new UserApprovalService();
