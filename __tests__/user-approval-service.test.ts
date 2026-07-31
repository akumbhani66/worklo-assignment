import { describe, it, expect, vi } from 'vitest';
import { callFor, createSupabaseMock, hasFilter } from './helpers/supabase-mock';

vi.mock('@/lib/debug-logger', () => ({
  logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
  apiCall: vi.fn(),
  apiResponse: vi.fn(),
  userAction: vi.fn(),
  batchStart: vi.fn(),
  batchComplete: vi.fn(),
  batchError: vi.fn(),
}));

const { userApprovalService } = await import('@/lib/user-approval-service');

const ok = (data: any) => ({ data, error: null });
const fails = (message: string) => ({ data: null, error: { message } });

describe('recording a decision', () => {
  it('stamps the decision on the approval row and leaves the profile alone', async () => {
    const { client, calls } = createSupabaseMock(() => ok([{ id: 'approval-1' }]));

    const result = await userApprovalService.approveUser('user-1', 'admin-1', 'looks fine', client);

    expect(result).toBe(true);

    const update = callFor(calls, 'pending_user_approvals', 'update');
    expect(update?.payload.status).toBe('approved');
    expect(update?.payload.reviewed_by).toBe('admin-1');
    expect(update?.payload.reviewed_at).toEqual(expect.any(String));
    expect(hasFilter(update, 'eq', 'user_id', 'user-1')).toBe(true);

    // The whole point of the task: reviewing a user must never touch user_profiles
    expect(calls.some((c) => c.table === 'user_profiles')).toBe(false);
    expect(calls.some((c) => c.op === 'delete')).toBe(false);
  });

  it('only updates rows that are still pending, so a second reviewer cannot overwrite', async () => {
    const { client, calls } = createSupabaseMock(() => ok([{ id: 'approval-1' }]));

    await userApprovalService.approveUser('user-1', 'admin-1', undefined, client);

    expect(
      hasFilter(callFor(calls, 'pending_user_approvals', 'update'), 'eq', 'status', 'pending'),
    ).toBe(true);
  });

  it('reports failure when no pending request matched', async () => {
    const { client } = createSupabaseMock(() => ok([]));

    await expect(
      userApprovalService.approveUser('user-1', 'admin-1', undefined, client),
    ).resolves.toBe(false);
  });

  it('reports failure when the update errors', async () => {
    const { client } = createSupabaseMock(() => fails('permission denied'));

    await expect(
      userApprovalService.rejectUser('user-1', 'admin-1', undefined, client),
    ).resolves.toBe(false);
  });

  it('rejects with the rejected status rather than approved', async () => {
    const { client, calls } = createSupabaseMock(() => ok([{ id: 'approval-1' }]));

    await userApprovalService.rejectUser('user-1', 'admin-1', 'incomplete details', client);

    expect(callFor(calls, 'pending_user_approvals', 'update')?.payload.status).toBe('rejected');
  });

  it('returns false when no client is available instead of throwing', async () => {
    await expect(
      userApprovalService.approveUser('user-1', 'admin-1', undefined, null),
    ).resolves.toBe(false);
  });
});

describe('bulk approval', () => {
  it('splits the ids that were approved from the ones that were not', async () => {
    // Only the row belonging to user-2 is still pending
    const { client } = createSupabaseMock((call) =>
      call.filters.some(([, column, value]) => column === 'user_id' && value === 'user-2')
        ? ok([{ id: 'approval-2' }])
        : ok([]),
    );

    const result = await userApprovalService.bulkApproveUsers(
      ['user-1', 'user-2', 'user-3'],
      'admin-1',
      undefined,
      client,
    );

    expect(result.successful).toEqual(['user-2']);
    expect(result.failed).toEqual(['user-1', 'user-3']);
  });

  it('handles an empty list without touching the database', async () => {
    const { client, calls } = createSupabaseMock(() => ok([]));

    const result = await userApprovalService.bulkApproveUsers([], 'admin-1', undefined, client);

    expect(result).toEqual({ successful: [], failed: [] });
    expect(calls).toHaveLength(0);
  });
});

describe('requesting approval', () => {
  it('does not queue a second request when one is already pending', async () => {
    const { client, calls } = createSupabaseMock(() => ok({ id: 'existing-request' }));

    await expect(userApprovalService.requestApproval('user-1', client)).resolves.toBe(true);
    expect(calls.some((c) => c.op === 'insert')).toBe(false);
  });

  it('queues a pending request when the user has none', async () => {
    const { client, calls } = createSupabaseMock(() => ok(null));

    await expect(userApprovalService.requestApproval('user-1', client)).resolves.toBe(true);

    const insert = callFor(calls, 'pending_user_approvals', 'insert');
    expect(insert?.payload).toEqual({ user_id: 'user-1', status: 'pending' });
  });
});

describe('approval status', () => {
  it('is approved only when an approved row exists', async () => {
    const { client, calls } = createSupabaseMock(() => ok({ id: 'approval-1' }));

    await expect(userApprovalService.isUserApproved('user-1', client)).resolves.toBe(true);
    expect(hasFilter(calls[0], 'eq', 'status', 'approved')).toBe(true);
  });

  it('is not approved when nothing comes back', async () => {
    const { client } = createSupabaseMock(() => ok(null));

    await expect(userApprovalService.isUserApproved('user-1', client)).resolves.toBe(false);
  });
});

describe('approval stats', () => {
  it('returns the shape the admin page renders, counting pending per request day', async () => {
    const { client } = createSupabaseMock(() =>
      ok([
        { status: 'pending', created_at: '2026-07-31T09:00:00Z' },
        { status: 'pending', created_at: '2026-07-31T17:30:00Z' },
        { status: 'pending', created_at: '2026-07-30T08:00:00Z' },
        { status: 'approved', created_at: '2026-07-29T08:00:00Z' },
        { status: 'rejected', created_at: '2026-07-28T08:00:00Z' },
      ]),
    );

    const stats = await userApprovalService.getApprovalStats(client);

    expect(stats).toEqual({
      total_pending: 3,
      total_approved: 1,
      total_rejected: 1,
      pending_by_date: { '2026-07-31': 2, '2026-07-30': 1 },
    });
  });

  it('degrades to zeroed totals rather than throwing when the query fails', async () => {
    const { client } = createSupabaseMock(() => fails('boom'));

    const stats = await userApprovalService.getApprovalStats(client);

    expect(stats).toEqual({
      total_pending: 0,
      total_approved: 0,
      total_rejected: 0,
      pending_by_date: {},
    });
  });
});

describe('listing pending users', () => {
  it('derives approval_requested_at from the row created_at', async () => {
    // pending_user_approvals has no approval_requested_at column; the admin UI still wants one
    const { client } = createSupabaseMock(() =>
      ok([
        {
          created_at: '2026-07-31T10:15:00Z',
          user_profiles: {
            id: 'user-1',
            name: 'Ghost User',
            email: 'ghost@worklo.test',
            image: null,
            bio: null,
            skills: [],
          },
        },
      ]),
    );

    const users = await userApprovalService.getPendingUsers(client);

    expect(users).toHaveLength(1);
    expect(users[0].id).toBe('user-1');
    expect(users[0].email).toBe('ghost@worklo.test');
    expect(users[0].approval_requested_at).toBe('2026-07-31T10:15:00Z');
  });

  it('accepts the embed as an array, which is how the generated types describe it', async () => {
    const { client } = createSupabaseMock(() =>
      ok([
        {
          created_at: '2026-07-31T10:15:00Z',
          user_profiles: [
            {
              id: 'user-2',
              name: 'Chloe',
              email: 'chloe@worklo.test',
              image: null,
              bio: null,
              skills: [],
            },
          ],
        },
      ]),
    );

    const users = await userApprovalService.getPendingUsers(client);

    expect(users.map((u) => u.id)).toEqual(['user-2']);
  });

  it('skips rows whose profile has gone missing', async () => {
    const { client } = createSupabaseMock(() =>
      ok([{ created_at: '2026-07-31T10:15:00Z', user_profiles: null }]),
    );

    await expect(userApprovalService.getPendingUsers(client)).resolves.toEqual([]);
  });

  it('asks only for pending rows', async () => {
    const { client, calls } = createSupabaseMock(() => ok([]));

    await userApprovalService.getPendingUsers(client);

    expect(hasFilter(calls[0], 'eq', 'status', 'pending')).toBe(true);
  });
});
