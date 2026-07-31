import { describe, it, expect, vi } from 'vitest';
import { callFor, createSupabaseMock } from './helpers/supabase-mock';

vi.mock('@/lib/debug-logger', () => ({
  logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const { accountKanbanConfigService, DEFAULT_KANBAN_COLUMNS } =
  await import('@/lib/account-kanban-config-service');

const ok = (data: any) => ({ data, error: null });

// Every value this returns has to satisfy the projects.status CHECK constraint
const ALLOWED_STATUSES = ['planning', 'in_progress', 'review', 'complete', 'on_hold'];

describe('mapping a board column to a project status', () => {
  it('translates each default column to an allowed status', () => {
    const mapped = DEFAULT_KANBAN_COLUMNS.map((column) =>
      accountKanbanConfigService.getStatusForKanbanColumn(column.id),
    );

    expect(mapped).toEqual(['planning', 'in_progress', 'review', 'complete']);
    mapped.forEach((status) => expect(ALLOWED_STATUSES).toContain(status));
  });

  it('never returns a status the projects table would reject', () => {
    const columns = [
      ...DEFAULT_KANBAN_COLUMNS,
      { id: 'made-up', name: 'X', color: '#fff', order: 9 },
    ];

    columns.forEach((column) => {
      const status = accountKanbanConfigService.getStatusForKanbanColumn(column.id, columns);
      expect(ALLOWED_STATUSES).toContain(status);
    });
  });

  it('resolves a custom column to the standard column on its left', () => {
    // "Approved" sits between Review and Complete - dropping a project there must not
    // silently mark it complete
    const columns = [
      { id: 'planned', name: 'Planned', color: '#6B7280', order: 1 },
      { id: 'review', name: 'Review', color: '#F59E0B', order: 2 },
      { id: 'approved', name: 'Approved', color: '#8B5CF6', order: 3 },
      { id: 'complete', name: 'Complete', color: '#10B981', order: 4 },
    ];

    expect(accountKanbanConfigService.getStatusForKanbanColumn('approved', columns)).toBe('review');
  });

  it('falls back to planning for a column that is not on the board at all', () => {
    expect(accountKanbanConfigService.getStatusForKanbanColumn('does-not-exist')).toBe('planning');
  });

  it('falls back to planning for a custom column with nothing standard to its left', () => {
    const columns = [
      { id: 'triage', name: 'Triage', color: '#fff', order: 1 },
      { id: 'complete', name: 'Complete', color: '#10B981', order: 2 },
    ];

    expect(accountKanbanConfigService.getStatusForKanbanColumn('triage', columns)).toBe('planning');
  });
});

describe('loading an account board', () => {
  it('returns the stored columns when a config already exists', async () => {
    const stored = [{ id: 'planned', name: 'Backlog', color: '#000', order: 1 }];
    const { client, calls } = createSupabaseMock(() =>
      ok({ id: 'cfg-1', account_id: 'account-1', columns: stored }),
    );

    const config = await accountKanbanConfigService.getOrCreateAccountKanbanConfig(
      'account-1',
      client,
    );

    expect(config.columns).toEqual(stored);
    expect(calls.some((c) => c.op === 'insert')).toBe(false);
  });

  it('seeds the default columns the first time an account board is opened', async () => {
    const { client, calls } = createSupabaseMock((call) =>
      call.op === 'insert'
        ? ok({ id: 'cfg-1', account_id: 'account-1', columns: DEFAULT_KANBAN_COLUMNS })
        : ok(null),
    );

    const config = await accountKanbanConfigService.getOrCreateAccountKanbanConfig(
      'account-1',
      client,
    );

    expect(config.columns).toEqual(DEFAULT_KANBAN_COLUMNS);
    expect(callFor(calls, 'account_kanban_configs', 'insert')?.payload).toEqual({
      account_id: 'account-1',
      columns: DEFAULT_KANBAN_COLUMNS,
    });
  });

  it('treats an empty column list as unconfigured, so the board is never blank', async () => {
    // columns JSONB defaults to '[]', which would otherwise render a board with no columns
    const { client } = createSupabaseMock(() => ok({ account_id: 'account-1', columns: [] }));

    const config = await accountKanbanConfigService.getOrCreateAccountKanbanConfig(
      'account-1',
      client,
    );

    expect(config.columns).toEqual(DEFAULT_KANBAN_COLUMNS);
  });

  it('reads back the winner when a concurrent request already inserted the config', async () => {
    const raced = [{ id: 'planned', name: 'Planned', color: '#6B7280', order: 1 }];
    let selects = 0;

    const { client } = createSupabaseMock((call) => {
      if (call.op === 'insert') {
        return { data: null, error: { code: '23505', message: 'duplicate key' } };
      }
      selects += 1;
      // First read finds nothing; the read after the failed insert finds the racing row
      return selects === 1 ? ok(null) : ok({ account_id: 'account-1', columns: raced });
    });

    const config = await accountKanbanConfigService.getOrCreateAccountKanbanConfig(
      'account-1',
      client,
    );

    expect(config.columns).toEqual(raced);
  });

  it('degrades to the defaults when there is no client', async () => {
    const config = await accountKanbanConfigService.getOrCreateAccountKanbanConfig(
      'account-1',
      null,
    );

    expect(config.columns).toEqual(DEFAULT_KANBAN_COLUMNS);
    expect(config.account_id).toBe('account-1');
  });
});
