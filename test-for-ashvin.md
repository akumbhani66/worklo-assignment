# Worklo Assessment — Revised Requirements (Round 2)

## Context

The assigner replaced the original assignment. The new `README (1).md` states **"Admin Users at `/admin/users` is already done. Do not rebuild it."** and instead asks for four features. Two of them turn out to be the exact modules that were missing and breaking `npm run build` all along — so the broken build was partly the assignment, not packaging sloppiness.

Round 3 is a next-day interview grading *why* decisions were made — design trade-offs, code quality, problem-solving — explicitly "not just about whether the assignment works." So written reasoning matters as much as working code.

**Verified working baseline:** Supabase project provisioned, `schema.sql` + `seed-roles.sql` applied cleanly, 17 test users seeded, `/admin/users` confirmed working end-to-end via browser. Login is the `@test.local` role-select demo (password `Test1234!`); click **Admin**.

---

## What the README under-specifies

The task list names fewer methods than the code actually calls. Interfaces are **pinned by existing call sites** — these are not design choices:

### `lib/user-approval-service.ts` — README names 4, code needs 7 + a type

| Method | Signature (from call sites) | Called by |
|---|---|---|
| `getPendingUsers()` | → `PendingUser[]` | `pending/page.tsx:80`, `api/users/pending:22` |
| `getApprovalStats()` | → `{total_pending, total_approved, total_rejected, pending_by_date}` | `pending/page.tsx:97` (shape fixed at `:38-43`) |
| `approveUser(userId, approverId, reason)` | → `boolean` | `pending/page.tsx:121`, `api/users/approve:54` |
| `rejectUser(userId, approverId, reason)` | → `boolean` | `pending/page.tsx:171`, `api/users/approve:68` |
| **`bulkApproveUsers(userIds, approverId, reason)`** | → `{successful: string[], …}` | `pending/page.tsx:226` — **not in README** |
| **`isUserApproved(userId)`** | → `boolean` | `pending-approval/page.tsx:41` — **not in README** |
| **`requestApproval(userId)`** | → `boolean` | `pending-approval/page.tsx:96` — **not in README** |
| `export type PendingUser` | needs `id`, `approval_requested_at` | `pending/page.tsx:8,33` |

The README's "make both pages work end-to-end" implies all seven.

### `lib/account-service.ts` — 8 methods + 5 types, plus an unmentioned second service

Required: `getAllAccounts(adminClient)`, `getUserAccounts(userId, adminClient)`, `getAccountById(id, undefined, queryClient)`, `getAccountMetrics(id, queryClient)`, `getUrgentItems(id, queryClient)`, `canUserAccessAccount(...)`, `hasFullAccountAccess(userId, accountId, supabase)`, `deleteProject(projectId)`.
Types: `Account`, `AccountWithProjects`, `AccountMetrics`, `UrgentItem`, `ProjectWithDetails`.

**Not mentioned in the README:** `components/account-overview.tsx` also references undefined `KanbanColumn` (type) and `accountKanbanConfigService` with `getOrCreateAccountKanbanConfig()` and `getStatusForKanbanColumn(colId, columns)` (lines 72, 93, 310, 422). Schema has `account_kanban_configs`. This file cannot compile without them.

---

## Critical dependency the README doesn't state

**Task 3 is blocked by Task 2.** The issues stub lives *inside* `components/account-overview.tsx`, which imports from `@/lib/account-service` at line 31-37. That file cannot compile until `account-service` **and** the kanban config service exist. Task 3 cannot be delivered standalone.

**Task 4 has a smaller blocker:** `lib/hooks/use-data.ts:4` imports `TimePeriod` from `@/components/capacity-trend-chart`, which does not exist.

Dependency order is therefore: **1 → 2 → 3 → 4**.

---

## Task-by-task: what exists vs. what's needed

### 1. Pending User Approvals
- **Exists:** `pending_user_approvals` table (`status`, `reviewed_by`, `reviewed_at`) — clean fit. Both API routes (`api/users/pending`, `api/users/approve`) fully written, only the service import is broken. Both pages fully built (17.6 KB).
- **Needed:** just `lib/user-approval-service.ts` with the 7 methods above.
- **Note:** "do not delete profiles" mirrors the `/admin/users` soft-delete pattern — set `status` + `reviewed_by` + `reviewed_at`, never delete.
- **Smallest, cleanest task. Start here.**

### 2. Account Service
- **Exists:** `account_members.removed_at` column ✓ (soft-remove target). `accounts`, `projects`, `account_kanban_configs` tables. `/api/accounts/[accountId]/members/route.js` already calls `accountService.canUserAccessAccount`.
- **Needed:** `lib/account-service.ts` (8 methods, 5 types) + a kanban config service.
- **Largest and riskiest task.**

### 3. Project Issues UI
- **Exists:** APIs complete — `GET`/`POST` `/api/projects/[projectId]/issues`, `PUT`/`DELETE` `.../[issueId]`. GET returns `{issues:[…]}` with joined `user_profiles:created_by` and `resolver_profiles:resolved_by`. Schema `status` CHECK is exactly `('open','in_progress','resolved')` — matches the README. **The Active Issues card markup already exists** (`account-overview.tsx:657-700`).
- **Needed:** replace hardcoded `const [activeIssues] = useState<any[]>([])` (line 130), implement `handleUpdateIssueStatus` (line 301), add create.
- **Smaller than it appears** — wiring, not building.

### 4. Capacity Dashboard
- **Exists:** 5 capacity API routes, all substantial. `/api/capacity?type=user|department|project|org&id=&weekStartDate=` → `{success, metrics}`, backed by `lib/services/capacity-service.js` which **is present**.
- **Needed:** replace the 32-line placeholder in `components/capacity-dashboard.tsx`, create `app/capacity/page.tsx`, and unblock `TimePeriod`.

---

## Unassigned blockers (still break `npm run build`)

Not in the task list, but the build stays red without them:

| Module | Breaks | Effort |
|---|---|---|
| `@/lib/animation-variants` | 5 dashboard widgets → `/dashboard` dead | Trivial — framer-motion variant objects |
| `@/components/capacity-trend-chart` | `lib/hooks/use-data.ts` → **blocks Task 4** | Small — needs a `TimePeriod` export |
| `@/lib/department-service` | `/departments` pages | Real work, not a task |
| `@/lib/task-service-db` | `task-create-edit-dialog.tsx` | Real work, not a task |

Recommendation: write the two trivial ones (they unblock Task 4 and `/dashboard`), leave the two real ones and document them.

---

## Scope reality

The process PDF budgets **2–3 hours**. This is two full service layers plus two UI features — realistically **12–20 hours** done properly. This mismatch should be raised with the assigner rather than absorbed silently.

---

## Recommended approach

1. **`lib/user-approval-service.ts`** — all 7 methods, soft-status updates only. Verify both pages.
2. **`lib/account-service.ts`** + kanban config service — unblocks `/accounts` *and* Task 3.
3. **Issues UI** — fetch, create, status transitions into the existing card.
4. **Unblock `TimePeriod` + `animation-variants`**, then capacity dashboard + `app/capacity/page.tsx`.
5. **`DECISIONS.md`** — trade-offs, what was left out and why. This is Round 3 preparation.
6. **Tests** — `vitest.config.ts` targets `__tests__/**`, currently empty. Cover the approval service's state transitions and the soft-remove guards.

## Verification

- `npm run build` — should progress past `user-approval-service`, `account-service`, `animation-variants`
- `/admin/users/pending` — approve/reject a user, confirm `pending_user_approvals.status` flips and `user_profiles` row survives (psql via pooler, see below)
- `/accounts` — list renders; remove a member, confirm `account_members.removed_at` is stamped, not deleted
- Account detail → Active Issues — create an issue, walk `open → in_progress → resolved`, confirm via `GET /api/projects/[id]/issues`
- `/capacity` — renders weekly metrics from `/api/capacity`
- psql: `postgresql://postgres.cfeoydmxwyobnzuosyog@aws-1-ap-northeast-2.pooler.supabase.com:5432/postgres?sslmode=require`
