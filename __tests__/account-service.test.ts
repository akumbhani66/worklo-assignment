import { describe, it, expect, vi } from 'vitest';
import { callFor, createSupabaseMock, hasFilter } from './helpers/supabase-mock';

vi.mock('@/lib/debug-logger', () => ({
  logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const { accountService } = await import('@/lib/account-service');

const ok = (data: any) => ({ data, error: null });

describe('removing an account member', () => {
  it('closes the membership by stamping removed_at instead of deleting the row', async () => {
    const { client, calls } = createSupabaseMock(() => ok(null));

    const result = await accountService.removeAccountMember('account-1', 'user-1', client);

    expect(result).toBe(true);

    const update = callFor(calls, 'account_members', 'update');
    expect(update?.payload.removed_at).toEqual(expect.any(String));
    expect(hasFilter(update, 'eq', 'account_id', 'account-1')).toBe(true);
    expect(hasFilter(update, 'eq', 'user_id', 'user-1')).toBe(true);

    // Who worked on an account has to outlive their removal
    expect(calls.some((c) => c.op === 'delete')).toBe(false);
  });

  it('only closes a membership that is still open, so removed_at is never overwritten', async () => {
    const { client, calls } = createSupabaseMock(() => ok(null));

    await accountService.removeAccountMember('account-1', 'user-1', client);

    expect(hasFilter(callFor(calls, 'account_members', 'update'), 'is', 'removed_at', null)).toBe(
      true,
    );
  });

  it('reports failure rather than throwing when the update errors', async () => {
    const { client } = createSupabaseMock(() => ({ data: null, error: { message: 'denied' } }));

    await expect(accountService.removeAccountMember('a', 'u', client)).resolves.toBe(false);
  });
});

describe('reading a user’s accounts', () => {
  it('ignores memberships that have been soft-removed', async () => {
    const { client, calls } = createSupabaseMock(() => ok([]));

    await accountService.getUserAccounts('user-1', client);

    const membership = callFor(calls, 'account_members');
    expect(hasFilter(membership, 'is', 'removed_at', null)).toBe(true);
    expect(hasFilter(membership, 'eq', 'user_id', 'user-1')).toBe(true);
  });

  it('merges managed accounts with member accounts without duplicating either', async () => {
    const managed = [{ id: 'acc-1', name: 'Northwind Trading' }];
    const members = [{ account_id: 'acc-1' }, { account_id: 'acc-2' }];
    const memberAccounts = [{ id: 'acc-2', name: 'Meridian Health' }];

    const { client } = createSupabaseMock((call) => {
      if (call.table === 'account_members') return ok(members);
      // The managed lookup filters on account_manager_id; the member lookup uses an id IN filter
      if (call.filters.some(([, column]) => column === 'account_manager_id')) return ok(managed);
      return ok(memberAccounts);
    });

    const accounts = await accountService.getUserAccounts('user-1', client);

    // acc-1 is managed AND a membership - it must appear once, and the list is name sorted
    expect(accounts.map((a: any) => a.id)).toEqual(['acc-2', 'acc-1']);
  });

  it('returns an empty list when no client is available', async () => {
    await expect(accountService.getUserAccounts('user-1', null)).resolves.toEqual([]);
  });
});

describe('deleting a project', () => {
  it('is a real delete, unlike membership removal', async () => {
    const { client, calls } = createSupabaseMock(() => ok(null));

    await expect(accountService.deleteProject('project-1', client)).resolves.toBe(true);

    const call = callFor(calls, 'projects', 'delete');
    expect(call).toBeDefined();
    expect(hasFilter(call, 'eq', 'id', 'project-1')).toBe(true);
  });
});
