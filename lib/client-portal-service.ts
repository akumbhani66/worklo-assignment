/**
 * Client portal service.
 *
 * Everything a client-role user can reach: the projects on their own accounts,
 * the approve/reject gate on a workflow, and satisfaction feedback. Access is
 * always scoped through account_members so a client can never address a project
 * by id alone.
 *
 * Only API routes import this, so the client fallback is the service-role one. Falling back to
 * the browser client would hand every caller a null and turn these into silent no-ops.
 */
import crypto from 'crypto';
import { createAdminSupabaseClient } from './supabase-server';
import { logger } from './debug-logger';
import { progressWorkflowStep } from './workflow-execution-service';

const DEFAULT_INVITE_DAYS = 7;

const CLIENT_PROJECT_SELECT = `id, name, description, status, priority,
   start_date, end_date, estimated_hours, actual_hours, account_id, created_at,
   accounts(id, name)`;

/**
 * Account ids a client user belongs to.
 * Returns [] rather than throwing so callers degrade into "no projects".
 */
async function getClientAccountIds(supabase: any, clientUserId: string) {
  const { data, error } = await supabase
    .from('account_members')
    .select('account_id')
    .eq('user_id', clientUserId)
    .is('removed_at', null);

  if (error) {
    logger.error('Failed to load client account memberships', { clientUserId }, error);
    return [];
  }

  return (data || []).map((m: any) => m.account_id);
}

/**
 * Invite an external client onto an account.
 * @param input Account, email, inviter, and an optional expiry override in days
 * @param supabaseClient Optional client; falls back to the browser client
 * @returns The invitation row including the token the email links to
 */
export async function sendClientInvitation(
  input: {
    accountId: string;
    email: string;
    invitedBy: string;
    expiresInDays?: number;
  },
  supabaseClient?: any,
) {
  const supabase = supabaseClient || createAdminSupabaseClient();
  if (!supabase) return null;

  try {
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + (input.expiresInDays || DEFAULT_INVITE_DAYS));

    const { data, error } = await supabase
      .from('client_portal_invitations')
      .insert({
        account_id: input.accountId,
        email: input.email.toLowerCase().trim(),
        token: crypto.randomBytes(32).toString('hex'),
        invited_by: input.invitedBy,
        status: 'pending',
        expires_at: expiresAt.toISOString(),
      })
      .select('*')
      .single();

    if (error) throw error;
    return data;
  } catch (error) {
    logger.error(
      'Failed to send client invitation',
      { accountId: input.accountId },
      error as Error,
    );
    return null;
  }
}

/**
 * Projects visible to a client user across all of their accounts.
 * @param clientUserId user_profiles.id of the client
 * @param supabaseClient Optional client; falls back to the browser client
 * @returns Projects, newest first, or [] when the client has no accounts
 */
export async function getClientProjects(clientUserId: string, supabaseClient?: any) {
  const supabase = supabaseClient || createAdminSupabaseClient();
  if (!supabase) return [];

  try {
    const accountIds = await getClientAccountIds(supabase, clientUserId);
    if (accountIds.length === 0) return [];

    const { data, error } = await supabase
      .from('projects')
      .select(CLIENT_PROJECT_SELECT)
      .in('account_id', accountIds)
      .order('created_at', { ascending: false });

    if (error) throw error;
    return data || [];
  } catch (error) {
    logger.error('Failed to load client projects', { clientUserId }, error as Error);
    return [];
  }
}

/**
 * Fetch one project, but only if the client is a member of its account.
 * @param clientUserId user_profiles.id of the client
 * @param projectId Project being requested
 * @param supabaseClient Optional client; falls back to the browser client
 * @returns The project, or null when it does not exist or is not theirs
 */
export async function getClientProjectById(
  clientUserId: string,
  projectId: string,
  supabaseClient?: any,
) {
  const supabase = supabaseClient || createAdminSupabaseClient();
  if (!supabase) return null;

  try {
    const accountIds = await getClientAccountIds(supabase, clientUserId);
    if (accountIds.length === 0) return null;

    const { data, error } = await supabase
      .from('projects')
      .select(CLIENT_PROJECT_SELECT)
      .eq('id', projectId)
      .in('account_id', accountIds)
      .maybeSingle();

    if (error) throw error;
    return data;
  } catch (error) {
    logger.error('Failed to load client project', { clientUserId, projectId }, error as Error);
    return null;
  }
}

/**
 * Approve a project at a client-facing workflow node.
 *
 * Delegates the actual transition to the execution service so client approvals
 * follow exactly the same branch rules as internal ones.
 * @param input Project, workflow instance, approver, optional notes and client
 * @returns { success, nextNode } or { success: false, error }
 */
export async function clientApproveProject(input: {
  projectId: string;
  workflowInstanceId: string;
  clientUserId: string;
  notes?: string | null;
  supabaseClient?: any;
}) {
  const supabase = input.supabaseClient || createAdminSupabaseClient();
  if (!supabase) return { success: false, error: 'Database connection failed' };

  const project = await getClientProjectById(input.clientUserId, input.projectId, supabase);
  if (!project) return { success: false, error: 'Project not found or access denied' };

  const result = await progressWorkflowStep(
    supabase,
    input.workflowInstanceId,
    null,
    input.clientUserId,
    'approve',
    input.notes || null,
  );

  return { success: result.success, error: result.error, nextNode: result.nextNode };
}

/**
 * Reject a project and log the client's issues against it.
 *
 * The issues are written first: if the workflow transition fails, the team
 * still has the feedback that explains the rejection.
 * @param input Project, workflow instance, rejector, notes, issues and client
 * @returns { success, issues_created } or { success: false, error }
 */
export async function clientRejectProject(input: {
  projectId: string;
  workflowInstanceId: string;
  clientUserId: string;
  notes?: string | null;
  issues?: string[];
  supabaseClient?: any;
}) {
  const supabase = input.supabaseClient || createAdminSupabaseClient();
  if (!supabase) return { success: false, error: 'Database connection failed' };

  const project = await getClientProjectById(input.clientUserId, input.projectId, supabase);
  if (!project) return { success: false, error: 'Project not found or access denied' };

  const issues = (input.issues || []).filter((content) => Boolean(content && content.trim()));

  if (issues.length > 0) {
    const { error } = await supabase.from('project_issues').insert(
      issues.map((content) => ({
        project_id: input.projectId,
        content: content.trim(),
        status: 'open',
        created_by: input.clientUserId,
      })),
    );

    if (error) {
      logger.error('Failed to log client rejection issues', { projectId: input.projectId }, error);
    }
  }

  const result = await progressWorkflowStep(
    supabase,
    input.workflowInstanceId,
    null,
    input.clientUserId,
    'reject',
    input.notes || null,
  );

  return {
    success: result.success,
    error: result.error,
    nextNode: result.nextNode,
    issues_created: issues.length,
  };
}

/**
 * Record a client's satisfaction feedback on a project.
 * @param input Scores and free-text answers, plus the transition it followed
 * @param supabaseClient Optional client; falls back to the browser client
 * @returns The stored feedback row, or null on failure
 */
export async function submitClientFeedback(
  input: {
    projectId: string;
    clientUserId: string;
    satisfactionScore?: number;
    whatWentWell?: string;
    whatNeedsImprovement?: string;
    workflowHistoryId?: string;
  },
  supabaseClient?: any,
) {
  const supabase = supabaseClient || createAdminSupabaseClient();
  if (!supabase) return null;

  try {
    const { data, error } = await supabase
      .from('client_feedback')
      .insert({
        project_id: input.projectId,
        client_user_id: input.clientUserId,
        satisfaction_score: input.satisfactionScore ?? null,
        what_went_well: input.whatWentWell ?? null,
        what_needs_improvement: input.whatNeedsImprovement ?? null,
        workflow_history_id: input.workflowHistoryId ?? null,
      })
      .select('*')
      .single();

    if (error) throw error;
    return data;
  } catch (error) {
    logger.error(
      'Failed to submit client feedback',
      { projectId: input.projectId },
      error as Error,
    );
    return null;
  }
}

/**
 * Every piece of client feedback, for the internal admin view.
 * @param supabaseClient Optional client; falls back to the browser client
 * @returns Feedback rows with project and author resolved, newest first
 */
export async function getAllClientFeedback(supabaseClient?: any) {
  const supabase = supabaseClient || createAdminSupabaseClient();
  if (!supabase) return [];

  try {
    const { data, error } = await supabase
      .from('client_feedback')
      .select(
        `*,
         projects(id, name, account_id, accounts(id, name)),
         client_user:user_profiles!client_user_id(id, name, email)`,
      )
      .order('submitted_at', { ascending: false });

    if (error) throw error;
    return data || [];
  } catch (error) {
    logger.error('Failed to load client feedback', {}, error as Error);
    return [];
  }
}
