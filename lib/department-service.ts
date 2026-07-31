/**
 * Department Service (server-side)
 * Departments own people through roles (roles.department_id -> user_roles.role_id) and own
 * projects only transitively, via the project assignments of those people.
 */
import { format, startOfWeek } from 'date-fns';
import { createAdminSupabaseClient } from './supabase-server';
import { DEFAULT_WEEKLY_HOURS } from './constants';
import { logger } from './debug-logger';
import { daysUntilDeadline } from './utils';
import type { Department } from './supabase';

export interface DepartmentWorkloadMember {
  userId: string;
  userName: string;
  workloadPercentage: number;
  workloadSentiment: string | null;
}

export interface DepartmentMetrics {
  id: string;
  name: string;
  description: string | null;
  activeProjects: number;
  teamSize: number;
  capacityUtilization: number;
  projectHealth: { healthy: number; atRisk: number; critical: number };
  workloadDistribution: DepartmentWorkloadMember[];
  recentProjects: any[];
}

interface WeeklyWorkload {
  members: DepartmentWorkloadMember[];
  utilization: number;
}

const DEPARTMENT_COLUMNS = 'id, name, description, created_at, updated_at';
const PROJECT_COLUMNS =
  'id, name, description, status, priority, end_date, estimated_hours, actual_hours, updated_at, account:accounts(name)';

const AT_RISK_WINDOW_DAYS = 7;
const RECENT_PROJECT_LIMIT = 5;

function currentWeekStart(): string {
  return format(startOfWeek(new Date(), { weekStartsOn: 1 }), 'yyyy-MM-dd');
}

function classifyProjectHealth(project: any): 'healthy' | 'atRisk' | 'critical' {
  if (project.status === 'complete') return 'healthy';

  const daysLeft = daysUntilDeadline(project.end_date);
  if (daysLeft === null) return 'healthy';
  if (daysLeft < 0) return 'critical';

  return daysLeft <= AT_RISK_WINDOW_DAYS ? 'atRisk' : 'healthy';
}

// Utilization feeds fixed-width progress bars and a 0-100 chart axis, so overtime is clamped
function toPercentage(hours: number, availableHours: number): number {
  if (availableHours <= 0) return 0;
  return Math.min(100, Math.round((hours / availableHours) * 100));
}

function toProjectView(project: any) {
  const account = Array.isArray(project.account) ? project.account[0] : project.account;

  return {
    id: project.id,
    name: project.name,
    description: project.description,
    status: project.status,
    priority: project.priority,
    accountName: account?.name || null,
    estimatedHours: project.estimated_hours,
    actualHours: project.actual_hours,
    endDate: project.end_date,
    daysUntilDeadline: daysUntilDeadline(project.end_date),
  };
}

async function fetchMemberIds(supabase: any, departmentId: string): Promise<string[]> {
  const { data, error } = await supabase
    .from('user_roles')
    .select('user_id, roles!inner(department_id)')
    .eq('roles.department_id', departmentId)
    .is('removed_at', null);

  if (error) throw error;

  // One person can hold several roles in the same department
  return Array.from(new Set((data || []).map((row: any) => row.user_id as string)));
}

async function fetchMemberProjects(supabase: any, memberIds: string[]): Promise<any[]> {
  if (memberIds.length === 0) return [];

  const { data: assignments, error: assignmentsError } = await supabase
    .from('project_assignments')
    .select('project_id')
    .in('user_id', memberIds)
    .is('removed_at', null);

  if (assignmentsError) throw assignmentsError;

  const projectIds = Array.from(
    new Set((assignments || []).map((assignment: any) => assignment.project_id as string)),
  );
  if (projectIds.length === 0) return [];

  const { data, error } = await supabase
    .from('projects')
    .select(PROJECT_COLUMNS)
    .in('id', projectIds)
    .order('updated_at', { ascending: false });

  if (error) throw error;

  return data || [];
}

async function fetchWeeklyWorkload(supabase: any, memberIds: string[]): Promise<WeeklyWorkload> {
  if (memberIds.length === 0) return { members: [], utilization: 0 };

  const weekStart = currentWeekStart();

  const [{ data: profiles, error: profilesError }, { data: availability }, { data: timeEntries }] =
    await Promise.all([
      supabase.from('user_profiles').select('id, name, workload_sentiment').in('id', memberIds),
      supabase
        .from('user_availability')
        .select('user_id, available_hours')
        .in('user_id', memberIds)
        .eq('week_start_date', weekStart),
      supabase
        .from('time_entries')
        .select('user_id, hours_logged')
        .in('user_id', memberIds)
        .eq('week_start_date', weekStart),
    ]);

  if (profilesError) throw profilesError;

  const availableByUser = new Map<string, number>();
  (availability || []).forEach((row: any) => {
    availableByUser.set(row.user_id, Number(row.available_hours) || 0);
  });

  const loggedByUser = new Map<string, number>();
  (timeEntries || []).forEach((row: any) => {
    const logged = loggedByUser.get(row.user_id) || 0;
    loggedByUser.set(row.user_id, logged + (Number(row.hours_logged) || 0));
  });

  let totalAvailableHours = 0;
  let totalLoggedHours = 0;

  const members = (profiles || []).map((profile: any) => {
    // Nobody is required to declare availability, so fall back to a standard work week
    const availableHours = availableByUser.get(profile.id) ?? DEFAULT_WEEKLY_HOURS;
    const loggedHours = loggedByUser.get(profile.id) || 0;

    totalAvailableHours += availableHours;
    totalLoggedHours += loggedHours;

    return {
      userId: profile.id,
      userName: profile.name || 'Unknown',
      workloadPercentage: toPercentage(loggedHours, availableHours),
      workloadSentiment: profile.workload_sentiment || null,
    };
  });

  return { members, utilization: toPercentage(totalLoggedHours, totalAvailableHours) };
}

class ServerDepartmentService {
  /**
   * Fetch every department, ordered by name
   * @param supabaseClient - Optional client override, defaults to the admin client
   * @returns Departments, or an empty array if the query fails
   */
  async getAllDepartments(supabaseClient?: any): Promise<Department[]> {
    const supabase = supabaseClient || createAdminSupabaseClient();
    if (!supabase) return [];

    try {
      const { data, error } = await supabase
        .from('departments')
        .select(DEPARTMENT_COLUMNS)
        .order('name');

      if (error) throw error;

      return (data || []) as Department[];
    } catch (error: unknown) {
      logger.error('Error fetching departments', {}, error as Error);
      return [];
    }
  }

  /**
   * Fetch a single department
   * @param departmentId - Department to look up
   * @param supabaseClient - Optional client override, defaults to the admin client
   * @returns The department, or null if it does not exist
   */
  async getDepartmentById(departmentId: string, supabaseClient?: any): Promise<Department | null> {
    const supabase = supabaseClient || createAdminSupabaseClient();
    if (!supabase) return null;

    try {
      const { data, error } = await supabase
        .from('departments')
        .select(DEPARTMENT_COLUMNS)
        .eq('id', departmentId)
        // maybeSingle so an unknown id comes back as null instead of a PGRST116 error
        .maybeSingle();

      if (error) throw error;

      return (data as Department) || null;
    } catch (error: unknown) {
      logger.error('Error fetching department', { departmentId }, error as Error);
      return null;
    }
  }

  /**
   * Build the headline numbers for a department: team size, project counts, project health and
   * this week's capacity utilization
   * @param departmentId - Department to summarise
   * @param supabaseClient - Optional client override, defaults to the admin client
   * @returns Metrics for the department, or null if it is missing or a query fails
   */
  async getDepartmentMetrics(
    departmentId: string,
    supabaseClient?: any,
  ): Promise<DepartmentMetrics | null> {
    const supabase = supabaseClient || createAdminSupabaseClient();
    if (!supabase) return null;

    try {
      const department = await this.getDepartmentById(departmentId, supabase);
      if (!department) return null;

      const memberIds = await fetchMemberIds(supabase, departmentId);
      const [projects, workload] = await Promise.all([
        fetchMemberProjects(supabase, memberIds),
        fetchWeeklyWorkload(supabase, memberIds),
      ]);

      const projectHealth = { healthy: 0, atRisk: 0, critical: 0 };
      projects.forEach((project: any) => {
        projectHealth[classifyProjectHealth(project)] += 1;
      });

      return {
        id: department.id,
        name: department.name,
        description: department.description,
        activeProjects: projects.filter((project: any) => project.status !== 'complete').length,
        teamSize: memberIds.length,
        capacityUtilization: workload.utilization,
        projectHealth,
        workloadDistribution: workload.members,
        // Projects already arrive newest-first from fetchMemberProjects
        recentProjects: projects.slice(0, RECENT_PROJECT_LIMIT).map(toProjectView),
      };
    } catch (error: unknown) {
      logger.error('Error building department metrics', { departmentId }, error as Error);
      return null;
    }
  }

  /**
   * Fetch the projects a department works on, flattened for the overview table
   * @param departmentId - Department whose projects to fetch
   * @param supabaseClient - Optional client override, defaults to the admin client
   * @returns Projects, or an empty array if the department has none or a query fails
   */
  async getDepartmentProjects(departmentId: string, supabaseClient?: any): Promise<any[]> {
    const supabase = supabaseClient || createAdminSupabaseClient();
    if (!supabase) return [];

    try {
      const memberIds = await fetchMemberIds(supabase, departmentId);
      const projects = await fetchMemberProjects(supabase, memberIds);

      return projects.map(toProjectView);
    } catch (error: unknown) {
      logger.error('Error fetching department projects', { departmentId }, error as Error);
      return [];
    }
  }
}

export const serverDepartmentService = new ServerDepartmentService();
