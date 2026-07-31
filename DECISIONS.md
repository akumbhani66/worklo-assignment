# Engineering Notes

Notes on how I approached the four tasks, what I decided and why, and what I would do next.

---

## What I built

| Task                      | Delivered                                                                                                                                                   |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Pending user approvals | `lib/user-approval-service.ts`; `/admin/users/pending` plus an approval check in the login flow that routes outstanding requests to `/pending-approval`     |
| 2. Account service        | `lib/account-service.ts` + `lib/account-kanban-config-service.ts`; `/accounts`, the account detail page, member soft-removal and the board-column save path |
| 3. Project issues UI      | Issues list, create, status transitions and a resolved-issues toggle in `components/account-overview.tsx`, plus `components/issue-create-dialog.tsx`        |
| 4. Capacity dashboard     | `components/capacity-dashboard.tsx` rebuilt, `components/capacity-trend-chart.tsx` added, new `/capacity` page and sidebar entry                            |

Alongside that: 35 unit tests (the repo had none), and the build now passes, which it did not when I received the repo.

## Reachability, and a claim I had to retract

An earlier draft of this document said `/pending-approval` "works end to end". That was wrong, and the way it was wrong is worth recording.

A reviewer pointed out that `/capacity` had no navigation link — it existed, it worked, and no user could get to it. I had verified the code paths I wrote rather than whether anyone could reach them. Auditing for that one pattern turned up several more instances, all inside delivered work:

- `/pending-approval` had **no inbound route at all**. Nothing in the auth flow ever checked approval state, so the page and the `isUserApproved` / `requestApproval` methods behind it were unreachable. Its one button also gave no feedback, because it reported only through `lib/debug-logger`, which is a no-op stub.
- The **Move Project dialog had no trigger** (`setMoveDialogOpen(true)` was never called), which made the entire `account-kanban-config-service` deliverable dead code — worse than `/capacity`, since there was not even a URL to type.
- **Board columns could not be saved**: the service had no update method and the `PUT` route had no caller, so every account was pinned to the defaults.
- **Account members could be listed but never removed**, and the removal route hard-deleted, contradicting the soft-delete contract five reads depend on.
- **Resolved issues became permanently invisible** once set, with nothing anywhere to list them.
- The account page's capacity card **errored for exactly the two roles that can open an account** — Executive Director and Account Manager held `view_all_accounts` but neither capacity permission. `/capacity` itself demanded `view_team_capacity`, which only Project Manager held, locking everyone else out of their own hours even though the API self-scopes that data.

All of the above are fixed. The lesson I would carry forward: "the code works" and "a user can reach it" are separate claims, and I verified only the first.

---

## The service interfaces were not my design

The brief lists four methods for the approval service. The code calls seven plus an exported type — `bulkApproveUsers`, `isUserApproved` and `requestApproval` appear only at call sites, never in the brief. Because the pages and API routes already existed and could not be changed without inventing a different app, I treated the call sites as the specification and read the interface off them:

- `app/admin/users/pending/page.tsx` fixes the stats shape exactly — its `useState` initialiser demands `total_pending`, `total_approved`, `total_rejected`, `pending_by_date`.
- `app/accounts/[accountId]/page.tsx` calls `getAccountById(accountId, undefined, queryClient)`. That middle argument is unused. I kept the positional slot and named it `_unusedUserId` rather than "fixing" the caller, because changing it would have been a change to code I was not asked to touch.

`lib/account-kanban-config-service.ts` is not mentioned anywhere in the brief. `account-overview.tsx` references `KanbanColumn` and `accountKanbanConfigService` and cannot compile without them, so Task 2 implicitly required a second service. The default column set and the id→status mapping were recovered from how the component uses them.

## Soft delete, deliberately

Approving or rejecting a user updates `status`, `reviewed_by` and `reviewed_at` on the existing `pending_user_approvals` row. Removing an account member stamps `account_members.removed_at`. Neither path deletes anything, and every read filters `removed_at IS NULL`.

This mirrors the pattern already established in `/admin/users`, which soft-removes via `user_roles.removed_at`. Consistency mattered more than my own preference here — a codebase with two different deletion philosophies is worse than one with a philosophy I might have chosen differently.

Two details worth calling out:

- `recordDecision` matches on `status = 'pending'` as well as `user_id`. Without that, a second reviewer or a double-click would overwrite the original decision and reviewer. With it, the second write matches zero rows and returns `false`.
- `deleteProject` is a genuine delete. The soft-delete rule covers people and their history, not project records, and the schema already cascades tasks, assignments, issues and workflow rows. I made that asymmetry explicit in a comment and in a test so it reads as a decision rather than an oversight.

## The optional `supabaseClient` parameter

Every service method takes an optional trailing Supabase client. This exists because the same services are called from both `'use client'` pages and server-side API routes, which need different clients — the browser client carries the user's session, while server contexts need a request-scoped or service-role client.

It also turned out to be the seam that makes the services testable. All 35 tests inject a fake PostgREST builder through that parameter; none of them touch a database.

**This parameter also caused the worst bug I hit.** `createClientSupabase()` returns `null` when `typeof window === 'undefined'`, so a service falling back to it silently does nothing on the server. Four API call sites were passing no client at all. `GET /api/users/pending` returned nothing, and approve/reject were dead — while the build was perfectly green. Fixed by passing the client each route already creates.

## Task 3 could not be built without Task 2

The issues stub lives inside `components/account-overview.tsx`, which imports from `@/lib/account-service`. That file cannot compile until Task 2 and the kanban service exist, so the tasks are not independent despite being numbered separately. I built them in dependency order: 1 → 2 → 3 → 4.

Task 3 turned out to be smaller than it reads. The "Active Issues & Roadblocks" card markup was already there; `activeIssues` was hardcoded to `[]` and `handleUpdateIssueStatus` was a no-op. The work was wiring, not building. I reused the existing `/api/projects/[projectId]/issues` endpoints rather than adding new ones, and applied the same optimistic-update-with-rollback pattern `/admin/users` uses for its remove action.

## Modules missing beyond the brief

Twelve modules were referenced but absent, and the build failed on them. Only two are named in the brief. I implemented the rest because a repo that does not build is not a deliverable, and because `/dashboard` and `/departments` were dead without them:

`animation-variants`, `capacity-trend-chart`, `task-service-db`, `department-service`, `role-management-service`, `workflow-execution-service`, `client-portal-service`, `form-service`, `workflow-service`.

`task-service-db` has exactly one import site and only ever needed a `Task` type. I left it a types module instead of inventing CRUD methods nothing calls.

## Bugs a green build did not catch

Everything below was found by running the app against a real Supabase instance, not by compiling it. This is the part I would most want to talk through.

1. **`getUserFromRequest` never existed** — imported by 33 API routes. CommonJS destructuring of a missing export yields `undefined` rather than throwing, so webpack resolved the module happily and every one of those routes failed at request time. Added to `lib/supabase-server.ts`.
2. **`admin` used but never defined** in four of the five capacity routes — a `ReferenceError` swallowed by a catch block into a generic 500. The whole capacity API was dead.
3. **`tasks.start_date` does not exist** — seven queries selected it, PostgREST rejected each with `42703`, the error was never checked, and allocated hours therefore always computed to zero. This is why the capacity dashboard showed `0h` against real allocations.
4. **`npm test` had never run** — `vitest.config.ts` failed with `ERR_REQUIRE_ESM` because the package is not ESM. Renamed to `vitest.config.mts`, matching the repo's existing `.mjs` configs.

5. **`roles.display_order` does not exist** — `/api/roles` selects and orders by it, so PostgREST rejects the query and `/admin/roles` returns 500. Here the column was the missing piece, not the query: `/api/roles/reorder` is built around `display_order` and `lib/supabase.ts:122` declares it required. I added it to `supabase/schema.sql`.

Items 2–5 pre-date my changes. The common thread is that all of them are invisible to `next build` and would have stayed invisible to a test suite that mocks the database — which mine does. That is a real limitation of the tests I wrote, and the reason I verified each task against live data as well.

### Two larger pre-existing problems I found but deliberately did not fix

**33 API routes reference an undeclared `admin`.** The route files are transpiled TS→JS output (the `_optionalChain` / `_nullishCoalesce` preambles give it away) and the conversion dropped their `const admin = createAdminSupabaseClient();` declarations. Each surviving reference throws a `ReferenceError` that the route's own catch block converts into a generic 403 or 500, so the build stays green and nothing logs a cause. It covers all of `/api/analytics/*`, `/api/tasks/*`, most of `/api/workflows/*`, `/api/time-entries`, and `/api/projects/[id]/{assignments,complete,reopen}`.

I fixed the six instances that block the four assessed tasks — the five capacity routes and `/api/accounts/[accountId]/members` — plus `/api/availability`, which backs capacity data. The remaining 33 are outside the brief and I left them rather than widen the diff. The fix is mechanical (add the import, declare the client after the auth preamble) and I would do it in a follow-up.

**Real sign-in and sign-up are unreachable.** `components/login-form.tsx` implements email/password sign-in and sign-up against working `signInWithEmail`/`signUpWithEmail` helpers, but it is rendered nowhere: both `/login` and `/signup` render `RoleSelectLogin`, a demo role-picker that signs in as fixed `@test.local` accounts. Nothing in the repo creates those accounts, so a fresh clone cannot log in at all until they are inserted by hand. Restoring real auth is a one-component swap, but it changes how the app is entered, so I flagged it rather than deciding it unilaterally.

## Trade-offs

- **Services return empty values instead of throwing.** A failed read degrades to `[]`, `null` or `false` and logs. This matches the existing services and keeps a broken widget from taking down a page, but it is also exactly how bugs 2 and 3 stayed hidden for so long. In a system I owned I would surface these to an error boundary rather than swallow them.
- **Two different allocation models exist.** `/api/capacity` reads explicit `task_week_allocations` rows; `/api/capacity/history` derives allocation by spreading `remaining_hours` across task date ranges. They disagree for the same user and week. I fixed the query error rather than unifying them, because picking a winner is a product decision, not a refactor.
- **No pagination anywhere.** Fine at this data volume, wrong at scale.

## What I would do next

1. Reconcile the two capacity allocation models.
2. Replace the swallow-and-log error handling with something that surfaces failures.
3. Add integration tests that hit a real database. The unit tests prove the logic; they cannot prove the queries are valid, which is precisely where the bugs were.
4. Tighten RLS. The policies in `supabase/schema.sql` use `USING (TRUE)` with no `TO service_role` clause, so they apply to `PUBLIC` and RLS is effectively open. Out of scope here, but it should not ship.

## Scope note

The process document budgets two to three hours. Four features plus twelve missing modules is a good deal more than that. I chose to deliver completely rather than partially, and to verify each task against live data rather than assume a passing build meant working software. Given the four bugs above, that verification was the most valuable time I spent.

## Verification

```bash
npm install
cp .env.local.template .env.local   # add Supabase URL + keys
# run supabase/schema.sql then supabase/seed-roles.sql in the SQL editor
npm run build   # passes
npm test        # 35 tests, 3 files
npm run dev
```

`/login` is a role-select demo; the seeded `@test.local` users it expects are not created by anything in the repo, so they have to be added manually. Each task needs a different role: **Admin** for `/admin/users/pending`, **Account Manager** for `/accounts`, **Project Manager** for `/capacity`.
