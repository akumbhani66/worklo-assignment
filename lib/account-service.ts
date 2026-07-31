/**
 * Account Service
 * Backs the accounts list and the account detail page: account reads, project rollups,
 * urgent items and the two account access checks.
 *
 * Account membership is soft-removed (account_members.removed_at), never deleted, so every
 * read here filters on removed_at IS NULL — same contract as user_roles in /admin/users.
 */
import { createClientSupabase } from './supabase';
import { logger } from './debug-logger';
import { daysUntilDeadline } from './utils';

export interface Account {
  id: string;
  name: string;
  description: string | null;
  status: string;
  primary_contact_name: string | null;
  primary_contact_email: string | null;
  account_manager_id: string | null;
  service_tier: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProjectWithDetails {
  id: string;
  name: string;
  description: string | null;
  account_id: string;
  status: string;
  priority: string;
  start_date: string | null;
  end_date: string | null;
  estimated_hours: number | null;
  actual_hours: number | null;
  created_by: string | null;
  assigned_user_id: string | null;
  created_at: string;
  updated_at: string;
  assigned_users: Array<{ id: string; name: string; image: string | null }>;
  departments: Array<{ id: string; name: string }>;
  workflow_step: string | null;
  daysUntilDeadline: number | null;
}

export interface AccountWithProjects extends Account {
  projects: ProjectWithDetails[];
}

export interface AccountMetrics {
  totalProjects: number;
  activeProjects: number;
  completedProjects: number;
  overdueProjects: number;
  upcomingDeadlines: number;
  pendingApprovals: number;
  healthScore: number;
}

export interface UrgentItem {
  id: string;
  type: 'overdue_project' | 'upcoming_deadline' | 'open_issue';
  title: string;
  description: string;
  priority: 'high' | 'medium';
  projectId: string;
  dueDate: string | null;
}

const ACCOUNT_COLUMNS =
  'id, name, description, status, primary_contact_name, primary_contact_email, ' +
  'account_manager_id, service_tier, created_at, updated_at';

const PROJECT_COLUMNS =
  'id, name, description, account_id, status, priority, start_date, end_date, ' +
  'estimated_hours, actual_hours, created_by, assigned_user_id, created_at, updated_at';

const DEADLINE_WINDOW_DAYS = 7;
const OPEN_ISSUE_LIMIT = 10;
const ISSUE_SUMMARY_LENGTH = 80;

const URGENCY_RANK: Record<UrgentItem['priority'], number> = { high: 0, medium: 1 };

const EMPTY_METRICS: AccountMetrics = {
  totalProjects: 0,
  activeProjects: 0,
  completedProjects: 0,
  overdueProjects: 0,
  upcomingDeadlines: 0,
  pendingApprovals: 0,
  healthScore: 0,
};

function unique(values: any[]): string[] {
  return Array.from(new Set(values.filter(Boolean))) as string[];
}

// PostgREST returns an embedded row as an object or as an array depending on the relationship
function embedded(value: any): any {
  return Array.isArray(value) ? value[0] : value;
}

function dayLabel(days: number): string {
  return days === 1 ? '1 day' : `${days} days`;
}

function summarize(text: string): string {
  const trimmed = (text || '').trim();
  return trimmed.length > ISSUE_SUMMARY_LENGTH
    ? `${trimmed.slice(0, ISSUE_SUMMARY_LENGTH)}...`
    : trimmed;
}

// Overdue work is what actually damages an account, so it carries most of the weight; deadlines
// inside the next week are a lighter warning. Ratios keep the score comparable between a
// three-project account and a thirty-project one.
function calculateHealthScore(total: number, overdue: number, upcoming: number): number {
  if (total === 0) return 100;

  const score = 100 - (overdue / total) * 60 - (upcoming / total) * 15;
  return Math.max(0, Math.round(score));
}

async function countPendingApprovals(supabase: any, projectIds: string[]): Promise<number> {
  if (projectIds.length === 0) return 0;

  const { data: instances, error: instancesError } = await supabase
    .from('workflow_instances')
    .select('id')
    .in('project_id', projectIds)
    .eq('status', 'active');

  if (instancesError) throw instancesError;

  const instanceIds = unique((instances || []).map((instance: any) => instance.id));
  if (instanceIds.length === 0) return 0;

  const { count, error } = await supabase
    .from('workflow_approvals')
    .select('id', { count: 'exact', head: true })
    .in('workflow_instance_id', instanceIds)
    .eq('status', 'pending');

  if (error) throw error;

  return count || 0;
}

/**
 * Attach the joined data the account overview renders on top of the raw project rows:
 * who is assigned, which departments they belong to, and where the project sits in its workflow.
 */
async function withProjectDetails(supabase: any, projects: any[]): Promise<ProjectWithDetails[]> {
  if (projects.length === 0) return [];

  const projectIds = projects.map((project: any) => project.id);

  const [{ data: assignments, error: assignmentsError }, { data: instances }] = await Promise.all([
    supabase
      .from('project_assignments')
      .select('project_id, user_id')
      .in('project_id', projectIds)
      .is('removed_at', null),
    supabase
      .from('workflow_instances')
      .select('project_id, current_node_id')
      .in('project_id', projectIds)
      .eq('status', 'active'),
  ]);

  if (assignmentsError) throw assignmentsError;

  const userIds = unique((assignments || []).map((assignment: any) => assignment.user_id));
  const nodeIds = unique((instances || []).map((instance: any) => instance.current_node_id));

  const [{ data: profiles }, { data: userRoles }, { data: nodes }] = await Promise.all([
    userIds.length
      ? supabase.from('user_profiles').select('id, name, image').in('id', userIds)
      : Promise.resolve({ data: [] }),
    userIds.length
      ? supabase
          .from('user_roles')
          .select('user_id, roles(departments(id, name))')
          .in('user_id', userIds)
          .is('removed_at', null)
      : Promise.resolve({ data: [] }),
    nodeIds.length
      ? supabase.from('workflow_nodes').select('id, label').in('id', nodeIds)
      : Promise.resolve({ data: [] }),
  ]);

  const profileById = new Map<string, any>((profiles || []).map((p: any) => [p.id, p]));
  const nodeLabelById = new Map<string, string>((nodes || []).map((n: any) => [n.id, n.label]));

  const departmentsByUser = new Map<string, Array<{ id: string; name: string }>>();
  (userRoles || []).forEach((row: any) => {
    const department = embedded(embedded(row.roles)?.departments);
    if (!department) return;

    const current = departmentsByUser.get(row.user_id) || [];
    if (!current.some((d) => d.id === department.id)) {
      current.push({ id: department.id, name: department.name });
    }
    departmentsByUser.set(row.user_id, current);
  });

  const assigneesByProject = new Map<string, string[]>();
  (assignments || []).forEach((assignment: any) => {
    const current = assigneesByProject.get(assignment.project_id) || [];
    current.push(assignment.user_id);
    assigneesByProject.set(assignment.project_id, current);
  });

  const stepByProject = new Map<string, string>();
  (instances || []).forEach((instance: any) => {
    const label = nodeLabelById.get(instance.current_node_id);
    if (label) stepByProject.set(instance.project_id, label);
  });

  return projects.map((project: any) => {
    const assigneeIds = assigneesByProject.get(project.id) || [];

    const assignedUsers = assigneeIds
      .map((userId) => profileById.get(userId))
      .filter(Boolean)
      .map((profile: any) => ({
        id: profile.id,
        name: profile.name || 'Unknown',
        image: profile.image || null,
      }));

    // Projects have no department of their own, so the department chips are the departments
    // of the people currently assigned to the project
    const departments: Array<{ id: string; name: string }> = [];
    assigneeIds.forEach((userId) => {
      (departmentsByUser.get(userId) || []).forEach((department) => {
        if (!departments.some((d) => d.id === department.id)) departments.push(department);
      });
    });

    return {
      ...project,
      assigned_users: assignedUsers,
      departments,
      workflow_step: stepByProject.get(project.id) || null,
      daysUntilDeadline: daysUntilDeadline(project.end_date),
    } as ProjectWithDetails;
  });
}

class AccountService {
  /**
   * Fetch every account, ordered by name
   * @param supabaseClient - Optional client override, defaults to the browser client
   * @returns Accounts, or an empty array if the query fails
   */
  async getAllAccounts(supabaseClient?: any): Promise<Account[]> {
    const supabase = supabaseClient || createClientSupabase();
    if (!supabase) return [];

    try {
      const { data, error } = await supabase.from('accounts').select(ACCOUNT_COLUMNS).order('name');

      if (error) throw error;

      return (data || []) as Account[];
    } catch (error: unknown) {
      logger.error('Error fetching accounts', {}, error as Error);
      return [];
    }
  }

  /**
   * Fetch the accounts a user belongs to, either as an active member or as the account manager
   * @param userId - User whose accounts to list
   * @param supabaseClient - Optional client override, defaults to the browser client
   * @returns Accounts the user can reach, or an empty array if the queries fail
   */
  async getUserAccounts(userId: string, supabaseClient?: any): Promise<Account[]> {
    const supabase = supabaseClient || createClientSupabase();
    if (!supabase) return [];

    try {
      const [
        { data: memberships, error: membershipsError },
        { data: managed, error: managedError },
      ] = await Promise.all([
        supabase
          .from('account_members')
          .select('account_id')
          .eq('user_id', userId)
          .is('removed_at', null),
        supabase.from('accounts').select(ACCOUNT_COLUMNS).eq('account_manager_id', userId),
      ]);

      if (membershipsError) throw membershipsError;
      if (managedError) throw managedError;

      const managedAccounts = (managed || []) as Account[];
      const managedIds = new Set(managedAccounts.map((account) => account.id));
      const memberIds = unique(
        (memberships || []).map((membership: any) => membership.account_id),
      ).filter((accountId) => !managedIds.has(accountId));

      let memberAccounts: Account[] = [];
      if (memberIds.length > 0) {
        const { data, error } = await supabase
          .from('accounts')
          .select(ACCOUNT_COLUMNS)
          .in('id', memberIds);

        if (error) throw error;
        memberAccounts = (data || []) as Account[];
      }

      return [...managedAccounts, ...memberAccounts].sort((a, b) => a.name.localeCompare(b.name));
    } catch (error: unknown) {
      logger.error('Error fetching user accounts', { userId }, error as Error);
      return [];
    }
  }

  /**
   * Fetch one account together with its projects
   * @param accountId - Account to load
   * @param supabaseClient - Optional client override, defaults to the browser client
   * @returns The account and its projects, or null if it does not exist or a query fails
   */
  async getAccountById(
    accountId: string,
    supabaseClient?: any,
  ): Promise<AccountWithProjects | null> {
    const supabase = supabaseClient || createClientSupabase();
    if (!supabase) return null;

    try {
      const { data: account, error } = await supabase
        .from('accounts')
        .select(ACCOUNT_COLUMNS)
        .eq('id', accountId)
        // maybeSingle so an unknown id comes back as null instead of a PGRST116 error
        .maybeSingle();

      if (error) throw error;
      if (!account) return null;

      const { data: projects, error: projectsError } = await supabase
        .from('projects')
        .select(PROJECT_COLUMNS)
        .eq('account_id', accountId)
        .order('created_at', { ascending: false });

      if (projectsError) throw projectsError;

      return {
        ...(account as Account),
        projects: await withProjectDetails(supabase, projects || []),
      };
    } catch (error: unknown) {
      logger.error('Error fetching account', { accountId }, error as Error);
      return null;
    }
  }

  /**
   * Build the headline numbers for the account overview
   * @param accountId - Account to summarise
   * @param supabaseClient - Optional client override, defaults to the browser client
   * @returns Metrics for the account, zeroed out if a query fails
   */
  async getAccountMetrics(accountId: string, supabaseClient?: any): Promise<AccountMetrics> {
    const supabase = supabaseClient || createClientSupabase();
    if (!supabase) return { ...EMPTY_METRICS };

    try {
      const { data, error } = await supabase
        .from('projects')
        .select('id, status, end_date')
        .eq('account_id', accountId);

      if (error) throw error;

      const projects = (data || []) as any[];
      const open = projects.filter((project) => project.status !== 'complete');

      const overdueProjects = open.filter((project) => {
        const daysLeft = daysUntilDeadline(project.end_date);
        return daysLeft !== null && daysLeft < 0;
      }).length;

      const upcomingDeadlines = open.filter((project) => {
        const daysLeft = daysUntilDeadline(project.end_date);
        return daysLeft !== null && daysLeft >= 0 && daysLeft <= DEADLINE_WINDOW_DAYS;
      }).length;

      return {
        totalProjects: projects.length,
        // On-hold projects still count as open work, but nobody is moving them forward
        activeProjects: open.filter((project) => project.status !== 'on_hold').length,
        completedProjects: projects.length - open.length,
        overdueProjects,
        upcomingDeadlines,
        pendingApprovals: await countPendingApprovals(
          supabase,
          projects.map((project) => project.id),
        ),
        healthScore: calculateHealthScore(projects.length, overdueProjects, upcomingDeadlines),
      };
    } catch (error: unknown) {
      logger.error('Error building account metrics', { accountId }, error as Error);
      return { ...EMPTY_METRICS };
    }
  }

  /**
   * Collect what needs attention on an account: overdue projects, deadlines inside the next
   * week, and unresolved project issues
   * @param accountId - Account to scan
   * @param supabaseClient - Optional client override, defaults to the browser client
   * @returns Urgent items ordered high priority first, or an empty array if a query fails
   */
  async getUrgentItems(accountId: string, supabaseClient?: any): Promise<UrgentItem[]> {
    const supabase = supabaseClient || createClientSupabase();
    if (!supabase) return [];

    try {
      const { data, error } = await supabase
        .from('projects')
        .select('id, name, end_date')
        .eq('account_id', accountId)
        .neq('status', 'complete');

      if (error) throw error;

      const projects = (data || []) as any[];
      const items: UrgentItem[] = [];

      projects.forEach((project) => {
        const daysLeft = daysUntilDeadline(project.end_date);
        if (daysLeft === null) return;

        if (daysLeft < 0) {
          items.push({
            id: `overdue-${project.id}`,
            type: 'overdue_project',
            title: project.name,
            description: `Overdue by ${dayLabel(Math.abs(daysLeft))}`,
            priority: 'high',
            projectId: project.id,
            dueDate: project.end_date,
          });
        } else if (daysLeft <= DEADLINE_WINDOW_DAYS) {
          items.push({
            id: `deadline-${project.id}`,
            type: 'upcoming_deadline',
            title: project.name,
            description: daysLeft === 0 ? 'Due today' : `Due in ${dayLabel(daysLeft)}`,
            priority: 'medium',
            projectId: project.id,
            dueDate: project.end_date,
          });
        }
      });

      const projectIds = projects.map((project) => project.id);
      if (projectIds.length > 0) {
        const { data: issues, error: issuesError } = await supabase
          .from('project_issues')
          .select('id, content, project_id')
          .in('project_id', projectIds)
          .neq('status', 'resolved')
          .order('created_at', { ascending: false })
          .limit(OPEN_ISSUE_LIMIT);

        if (issuesError) throw issuesError;

        const nameById = new Map<string, string>(projects.map((p) => [p.id, p.name]));
        (issues || []).forEach((issue: any) => {
          items.push({
            id: `issue-${issue.id}`,
            type: 'open_issue',
            title: summarize(issue.content),
            description: `Unresolved issue on ${nameById.get(issue.project_id) || 'a project'}`,
            priority: 'high',
            projectId: issue.project_id,
            dueDate: null,
          });
        });
      }

      return items.sort((a, b) => URGENCY_RANK[a.priority] - URGENCY_RANK[b.priority]);
    } catch (error: unknown) {
      logger.error('Error building urgent items', { accountId }, error as Error);
      return [];
    }
  }

  /**
   * Check whether a user can open an account at all, including read-only access earned through
   * a single project
   * @param userId - User to check
   * @param accountId - Account being opened
   * @param supabaseClient - Optional client override, defaults to the browser client
   * @returns True if the user reaches the account directly or through one of its projects
   */
  async canUserAccessAccount(
    userId: string,
    accountId: string,
    supabaseClient?: any,
  ): Promise<boolean> {
    const supabase = supabaseClient || createClientSupabase();
    if (!supabase) return false;

    try {
      if (await this.hasFullAccountAccess(userId, accountId, supabase)) return true;

      const { data, error } = await supabase
        .from('projects')
        .select('id, created_by, assigned_user_id')
        .eq('account_id', accountId);

      if (error) throw error;

      const projects = (data || []) as any[];
      if (projects.length === 0) return false;

      if (
        projects.some(
          (project) => project.created_by === userId || project.assigned_user_id === userId,
        )
      ) {
        return true;
      }

      const projectIds = projects.map((project) => project.id);
      const [{ data: assignments }, { data: stakeholders }, { data: tasks }] = await Promise.all([
        supabase
          .from('project_assignments')
          .select('id')
          .eq('user_id', userId)
          .in('project_id', projectIds)
          .is('removed_at', null)
          .limit(1),
        supabase
          .from('project_stakeholders')
          .select('id')
          .eq('user_id', userId)
          .in('project_id', projectIds)
          .limit(1),
        supabase
          .from('tasks')
          .select('id')
          .eq('assigned_to', userId)
          .in('project_id', projectIds)
          .limit(1),
      ]);

      return [assignments, stakeholders, tasks].some((rows: any) => (rows?.length || 0) > 0);
    } catch (error: unknown) {
      logger.error('Error checking account access', { userId, accountId }, error as Error);
      return false;
    }
  }

  /**
   * Check whether a user belongs to the account itself rather than to one of its projects.
   * Project-only access is read-only, so the overview uses this to decide what can be edited.
   * @param userId - User to check
   * @param accountId - Account being opened
   * @param supabaseClient - Optional client override, defaults to the browser client
   * @returns True if the user is the account manager or an active account member
   */
  async hasFullAccountAccess(
    userId: string,
    accountId: string,
    supabaseClient?: any,
  ): Promise<boolean> {
    const supabase = supabaseClient || createClientSupabase();
    if (!supabase) return false;

    try {
      const [{ data: account, error: accountError }, { data: membership, error: membershipError }] =
        await Promise.all([
          supabase.from('accounts').select('account_manager_id').eq('id', accountId).maybeSingle(),
          supabase
            .from('account_members')
            .select('id')
            .eq('account_id', accountId)
            .eq('user_id', userId)
            .is('removed_at', null)
            .limit(1),
        ]);

      if (accountError) throw accountError;
      if (membershipError) throw membershipError;

      return account?.account_manager_id === userId || (membership?.length || 0) > 0;
    } catch (error: unknown) {
      logger.error('Error checking full account access', { userId, accountId }, error as Error);
      return false;
    }
  }

  /**
   * Soft-remove a user from an account by stamping removed_at
   * @param accountId - Account the user is being removed from
   * @param userId - User to remove
   * @param supabaseClient - Optional client override, defaults to the browser client
   * @returns True if the membership was closed
   */
  async removeAccountMember(
    accountId: string,
    userId: string,
    supabaseClient?: any,
  ): Promise<boolean> {
    const supabase = supabaseClient || createClientSupabase();
    if (!supabase) return false;

    try {
      // Never DELETE: the record of who worked on an account has to outlive their removal
      const { error } = await supabase
        .from('account_members')
        .update({ removed_at: new Date().toISOString() })
        .eq('account_id', accountId)
        .eq('user_id', userId)
        .is('removed_at', null);

      if (error) throw error;

      return true;
    } catch (error: unknown) {
      logger.error('Error removing account member', { accountId, userId }, error as Error);
      return false;
    }
  }

  /**
   * Delete a project. Unlike account membership this is a real delete — the soft-remove rule
   * covers people, not project records.
   * @param projectId - Project to delete
   * @param supabaseClient - Optional client override, defaults to the browser client
   * @returns True if the project was deleted
   */
  async deleteProject(projectId: string, supabaseClient?: any): Promise<boolean> {
    const supabase = supabaseClient || createClientSupabase();
    if (!supabase) return false;

    try {
      // Tasks, assignments, updates, issues and workflow rows go with it via ON DELETE CASCADE
      const { error } = await supabase.from('projects').delete().eq('id', projectId);

      if (error) throw error;

      return true;
    } catch (error: unknown) {
      logger.error('Error deleting project', { projectId }, error as Error);
      return false;
    }
  }
}

export const accountService = new AccountService();
