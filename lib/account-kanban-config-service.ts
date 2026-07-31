/**
 * Account Kanban Config Service
 * Every account gets its own board layout, stored as a JSONB column list on
 * account_kanban_configs. This module owns the default layout and the translation between
 * column ids and the project statuses allowed by the projects table.
 */
import { createClientSupabase } from './supabase';
import { logger } from './debug-logger';

export interface KanbanColumn {
  id: string;
  name: string;
  color: string;
  order: number;
}

export interface AccountKanbanConfig {
  id?: string;
  account_id: string;
  columns: KanbanColumn[];
  created_at?: string;
  updated_at?: string;
}

export const DEFAULT_KANBAN_COLUMNS: KanbanColumn[] = [
  { id: 'planned', name: 'Planned', color: '#6B7280', order: 1 },
  { id: 'in-progress', name: 'In Progress', color: '#3B82F6', order: 2 },
  { id: 'review', name: 'Review', color: '#F59E0B', order: 3 },
  { id: 'complete', name: 'Complete', color: '#10B981', order: 4 },
];

// Column ids are hyphenated for the UI; project statuses are the snake_case values allowed by
// the projects.status CHECK constraint. These two maps are the only place that gap is bridged.
const STATUS_BY_COLUMN: Record<string, string> = {
  planned: 'planning',
  'in-progress': 'in_progress',
  review: 'review',
  complete: 'complete',
};

const COLUMN_BY_STATUS: Record<string, string> = {
  planning: 'planned',
  in_progress: 'in-progress',
  review: 'review',
  complete: 'complete',
  // on_hold has no column of its own — park it at the start so the card never disappears
  on_hold: 'planned',
};

const FALLBACK_STATUS = 'planning';

function toConfig(row: any, accountId: string): AccountKanbanConfig {
  // A row can exist with an empty columns array (the table default), which would render an
  // empty board — treat that as unconfigured
  const columns: KanbanColumn[] =
    Array.isArray(row?.columns) && row.columns.length > 0 ? row.columns : DEFAULT_KANBAN_COLUMNS;

  return { ...row, account_id: row?.account_id || accountId, columns };
}

class AccountKanbanConfigService {
  /**
   * Load an account's board, creating it with the default columns on first access
   * @param accountId - Account whose board to load
   * @param supabaseClient - Optional client override, defaults to the browser client
   * @returns The stored config, or an unsaved default config if the database is unreachable
   */
  async getOrCreateAccountKanbanConfig(
    accountId: string,
    supabaseClient?: any,
  ): Promise<AccountKanbanConfig> {
    // The board is presentation only, so a failed read degrades to the defaults rather than
    // leaving the overview without columns
    const fallback: AccountKanbanConfig = {
      account_id: accountId,
      columns: DEFAULT_KANBAN_COLUMNS,
    };

    const supabase = supabaseClient || createClientSupabase();
    if (!supabase) return fallback;

    try {
      const { data: existing, error } = await supabase
        .from('account_kanban_configs')
        .select('*')
        .eq('account_id', accountId)
        // maybeSingle so a missing config comes back as null instead of a PGRST116 error
        .maybeSingle();

      if (error) throw error;
      if (existing) return toConfig(existing, accountId);

      const { data: created, error: insertError } = await supabase
        .from('account_kanban_configs')
        .insert({ account_id: accountId, columns: DEFAULT_KANBAN_COLUMNS })
        .select()
        .single();

      if (insertError) {
        // 23505 means a concurrent request won the race on the account_id unique constraint,
        // so read back the config it created instead of failing
        if (insertError.code === '23505') {
          const { data: raced } = await supabase
            .from('account_kanban_configs')
            .select('*')
            .eq('account_id', accountId)
            .maybeSingle();

          if (raced) return toConfig(raced, accountId);
        }
        throw insertError;
      }

      return toConfig(created, accountId);
    } catch (error: unknown) {
      logger.error('Error loading account kanban config', { accountId }, error as Error);
      return fallback;
    }
  }

  /**
   * Save an account's board layout, creating the row if the account was never configured
   * @param accountId - Account whose board is being saved
   * @param columns - Full replacement column list, ordered by KanbanColumn.order
   * @param supabaseClient - Optional client override, defaults to the browser client
   * @returns The saved config, or null if the write failed
   */
  async updateAccountKanbanConfig(
    accountId: string,
    columns: KanbanColumn[],
    supabaseClient?: any,
  ): Promise<AccountKanbanConfig | null> {
    // An empty list reads back as unconfigured (see toConfig) and would silently restore the
    // defaults, so refuse it instead of reporting a save that undoes itself
    if (!Array.isArray(columns) || columns.length === 0) return null;

    const supabase = supabaseClient || createClientSupabase();
    if (!supabase) return null;

    try {
      // Upsert on the account_id unique constraint so the first save from an account that never
      // hit getOrCreate still lands, without a read-then-branch that can lose a race
      const { data, error } = await supabase
        .from('account_kanban_configs')
        .upsert(
          { account_id: accountId, columns, updated_at: new Date().toISOString() },
          { onConflict: 'account_id' },
        )
        .select()
        .single();

      if (error) throw error;

      return toConfig(data, accountId);
    } catch (error: unknown) {
      logger.error('Error saving account kanban config', { accountId }, error as Error);
      return null;
    }
  }

  /**
   * Resolve the project status a board column represents
   * @param columnId - Column a project is being dropped into
   * @param columns - The account's columns, needed to place custom ones
   * @returns A status accepted by the projects table
   */
  getStatusForKanbanColumn(
    columnId: string,
    columns: KanbanColumn[] = DEFAULT_KANBAN_COLUMNS,
  ): string {
    const status = STATUS_BY_COLUMN[columnId];
    if (status) return status;

    // Custom columns carry no status of their own. Resolve them to the nearest standard column
    // on their left, so dropping a project on an "Approved" column that sits between Review and
    // Complete leaves it in review instead of silently marking it done.
    const column = columns.find((candidate) => candidate.id === columnId);
    if (!column) return FALLBACK_STATUS;

    const precedingStandard = columns
      .filter((candidate) => STATUS_BY_COLUMN[candidate.id] && candidate.order <= column.order)
      .sort((a, b) => b.order - a.order)[0];

    return precedingStandard ? STATUS_BY_COLUMN[precedingStandard.id] : FALLBACK_STATUS;
  }

  /**
   * Resolve the board column a project belongs in
   * @param status - Current project status
   * @param columns - The account's columns
   * @returns The id of the column to render the project in
   */
  getKanbanColumnForStatus(
    status: string,
    columns: KanbanColumn[] = DEFAULT_KANBAN_COLUMNS,
  ): string {
    const columnId = COLUMN_BY_STATUS[status];
    const match = columns.find((column) => column.id === columnId);
    if (match) return match.id;

    // The account dropped the standard column from its board; show the project rather than lose it
    return columns[0]?.id || DEFAULT_KANBAN_COLUMNS[0].id;
  }
}

export const accountKanbanConfigService = new AccountKanbanConfigService();
