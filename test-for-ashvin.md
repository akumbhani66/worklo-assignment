# Task Requirements

Admin Users at `/admin/users` is already done. Do not rebuild it.

---

## 1. Pending User Approvals

**Subject:** Finish the user approval service.

**Content:**
- Implement `lib/user-approval-service.ts` (`getPendingUsers`, `approveUser`, `rejectUser`, `getApprovalStats`).
- Approve/reject must update `pending_user_approvals` — do not delete profiles.
- Make `/admin/users/pending` and `/pending-approval` work end-to-end.

---

## 2. Account Service

**Subject:** Finish the account service so `/accounts` works.

**Content:**
- Implement `lib/account-service.ts` methods used by the accounts pages.
- Load accounts, projects, and members from Supabase.
- Soft-remove members with `account_members.removed_at` when removing members.

---

## 3. Project Issues UI

**Subject:** Show and manage project issues in the UI.

**Content:**
- Replace the empty issues stub in `components/account-overview.tsx`.
- Use existing issue APIs (`/api/projects/[projectId]/issues`).
- Support list, create, and status change (`open` → `in_progress` → `resolved`).

---

## 4. Capacity Dashboard

**Subject:** Build the capacity page UI.

**Content:**
- Replace the placeholder in `components/capacity-dashboard.tsx`.
- Add `app/capacity/page.tsx`.
- Show weekly capacity using existing `/api/capacity` APIs.
