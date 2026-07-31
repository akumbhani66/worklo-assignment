/**
 * Task API types.
 *
 * Types only, despite the filename - the CRUD lives in app/api/tasks/*, which
 * talks to the authenticated server client rather than the browser one.
 * Shapes are derived from the generated Database types in supabase.ts so schema
 * drift shows up as a type error instead of quietly diverging.
 */

import type { Database, UserProfile } from './supabase';

type TaskRow = Database['public']['Tables']['tasks']['Row'];
type ProjectRow = Database['public']['Tables']['projects']['Row'];

/** The projection the task routes embed for related users. */
type UserRef = Pick<UserProfile, 'id' | 'name' | 'email'>;

/** Board columns a task can sit in. */
export type TaskStatus = TaskRow['status'];

export type TaskPriority = TaskRow['priority'];

/**
 * A task as returned by /api/tasks and /api/tasks/[taskId].
 *
 * Wider than the plain row exported from supabase.ts because POST and PATCH
 * select embedded relations. PUT does not, hence the optional markers.
 */
export interface Task extends TaskRow {
  created_by_user?: UserRef | null;
  assigned_to_user?: UserRef | null;
  project?: Pick<ProjectRow, 'id' | 'name'> | null;
}
