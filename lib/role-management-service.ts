/**
 * Role management service.
 *
 * Thin write layer over the `roles` table. Permission checks belong to the
 * caller; this module's job is to keep the update surface honest.
 */
import { createClientSupabase } from './supabase';
import { logger } from './debug-logger';

/**
 * Columns a role update is allowed to touch.
 *
 * The roles API forwards the raw request body, so anything not listed here is
 * dropped rather than trusted. `is_system_role` is deliberately absent: nothing
 * over HTTP should be able to promote a role into a protected one.
 */
const UPDATABLE_COLUMNS = [
  'name',
  'description',
  'department_id',
  'permissions',
  'hierarchy_level',
  'reporting_role_id',
] as const;

class RoleManagementService {
  /**
   * Fetch a single role with its department.
   * @param roleId Role to load
   * @param supabaseClient Optional client; falls back to the browser client
   * @returns The role, or null if it does not exist
   */
  async getRoleById(roleId: string, supabaseClient?: any) {
    const supabase = supabaseClient || createClientSupabase();
    if (!supabase) return null;

    try {
      const { data, error } = await supabase
        .from('roles')
        .select('*, departments(id, name)')
        .eq('id', roleId)
        .maybeSingle();

      if (error) throw error;
      return data;
    } catch (error) {
      logger.error('Failed to load role', { roleId }, error as Error);
      return null;
    }
  }

  /**
   * Apply a partial update to a role.
   * @param roleId Role to update
   * @param updates Raw request body; unknown keys are ignored
   * @param supabaseClient Optional client; falls back to the browser client
   * @returns The updated role, or null if it does not exist or nothing changed
   */
  async updateRole(roleId: string, updates: any, supabaseClient?: any) {
    const supabase = supabaseClient || createClientSupabase();
    if (!supabase) return null;

    const patch: any = {};
    for (const column of UPDATABLE_COLUMNS) {
      if (updates?.[column] !== undefined) patch[column] = updates[column];
    }

    if (typeof patch.name === 'string') patch.name = patch.name.trim();

    if (Object.keys(patch).length === 0) {
      logger.warn('Role update contained no updatable fields', { roleId });
      return this.getRoleById(roleId, supabase);
    }

    try {
      const { data, error } = await supabase
        .from('roles')
        .update(patch)
        .eq('id', roleId)
        .select('*, departments(id, name)')
        .maybeSingle();

      if (error) throw error;
      return data;
    } catch (error) {
      logger.error('Failed to update role', { roleId }, error as Error);
      return null;
    }
  }

  /**
   * Delete a role. System roles are refused outright.
   * @param roleId Role to delete
   * @param supabaseClient Optional client; falls back to the browser client
   * @returns true when the role was removed
   */
  async deleteRole(roleId: string, supabaseClient?: any) {
    const supabase = supabaseClient || createClientSupabase();
    if (!supabase) return false;

    try {
      const role = await this.getRoleById(roleId, supabase);
      if (!role) return false;
      if (role.is_system_role) {
        logger.warn('Refused to delete system role', { roleId });
        return false;
      }

      const { error } = await supabase.from('roles').delete().eq('id', roleId);
      if (error) throw error;
      return true;
    } catch (error) {
      logger.error('Failed to delete role', { roleId }, error as Error);
      return false;
    }
  }
}

export const roleManagementService = new RoleManagementService();
