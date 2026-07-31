# Worklo — Professional Services Automation Platform

Worklo is a full-stack PSA (Professional Services Automation) platform for managing projects, tasks, time tracking, workflows, and client relationships. Built with Next.js 14, React 18, TypeScript, and Supabase.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Framework | Next.js 14 (App Router) |
| Language | TypeScript 5 / React 18 |
| Database & Auth | Supabase (PostgreSQL + JWT) |
| Styling | Tailwind CSS 3 (dark mode) |
| Components | Radix UI primitives |
| Data Fetching | SWR |
| Validation | Zod 4 |
| Charts | Recharts |
| Animations | Framer Motion |
| Email | Nodemailer (SMTP) |
| Rate Limiting | Upstash Redis (optional) |
| Testing | Vitest + Playwright |
| Deployment | Vercel / standalone Docker |

---

## Features

- **Dashboard** — personalized overview of projects, tasks, collaborators, and deadlines
- **Project management** — full project lifecycle with assignments, updates, issues, and stakeholders
- **Task management** — task tracking with week allocations and time entries
- **Time tracking** — clock in/out sessions and time entry logs
- **Accounts** — client account management with member roles and invitations
- **Client portal** — dedicated portal for external clients to review and approve project work
- **Admin panel** — user management, role management, and pending user approvals
- **Workflow engine** — configurable workflow templates with nodes, connections, approvals, and history
- **Analytics** — dashboards for accounts, projects, team, time, and workflow metrics
- **Capacity planning** — resource availability and capacity tracking by user, department, and organization
- **RBAC** — dynamic role-based access control with granular permissions, departments, and a superadmin system role
- **Onboarding** — superadmin setup flow for new installations

---

## Admin Users (`/admin/users`) — Task Requirements

**Timeline: ~4–6 hours**

Build an admin page at **`/admin/users`** that lists platform users and lets admins soft-remove them.  
Permission required: `manage_users` (or `manage_user_roles`).  
Related files: `app/admin/users/page.tsx`, `app/api/users/route.js`, `app/api/users/[userId]/route.js`.

There are **4 required tasks**. Each one is explained below with goal, what to build, and how to verify.

---

### Task 1 — Users table (name, email, avatar, roles)

**Goal:** Show every active user in a clear table so an admin can scan who is on the platform and which roles they have.

**What to build**

| Column | What it shows | Data source |
|---|---|---|
| **Avatar** | Profile photo, or initials if no photo | `user_profiles.image` |
| **Name** | Display name | `user_profiles.name` |
| **Email** | Login / contact email | `user_profiles.email` |
| **Roles** | Badges for each active role (optionally with department) | `user_roles` → `roles` where `removed_at IS NULL` |

**Details**

- Load data from `GET /api/users` (not by querying Supabase directly from the browser).
- Only show **active** role assignments (`removed_at` is `null`). Soft-removed roles must not appear as badges.
- Users with no active roles should not appear in the list (they were soft-removed).
- Protect the page with `RoleGuard` so unauthorized users cannot open it.
- Include a remove (trash) action per row for Task 3 / Task 4.

**How to verify**

1. Sign in as an admin and open `/admin/users`.
2. Confirm the table shows avatar, name, email, and role badges.
3. Confirm users without permission are redirected / blocked.

---

### Task 2 — Server-side search (not client-side filtering)

**Goal:** Admins can find users by typing a name or email. Filtering must happen on the **server/database**, not by hiding rows in React state after downloading everyone.

**Why this matters**

- Client-side filtering = fetch all users once, then `users.filter(...)` in the browser. That does **not** pass this task.
- Server-side search = every search sends a new API request; Postgres returns only matching rows. This scales when the user list grows.

**What to build**

1. A search input on `/admin/users`.
2. Debounce typing (~300ms) so you do not spam the API on every keystroke.
3. Call the list API with a query param:

```http
GET /api/users?q=<search-term>
```

4. In `GET /api/users`, apply a Postgres case-insensitive match on **name** and **email**, for example:

```sql
name ILIKE '%term%' OR email ILIKE '%term%'
```

**What not to do**

- Do not load the full user list and then filter it only in React.
- Do not search only on the client after the first fetch.

**How to verify**

1. Type part of a known user’s name → only matching users return.
2. Type part of an email → matching users return.
3. Clear the search → full active list returns again.
4. In Network tab, confirm a new `/api/users?q=...` request fires for each search (after debounce).

---

### Task 3 — Soft-remove via `user_roles.removed_at` (do not delete profiles)

**Goal:** “Remove” a user from the admin list **without** deleting their profile row. Access is revoked by soft-deleting their role assignments.

**What “soft-remove” means**

| Action | Correct? | Explanation |
|---|---|---|
| `DELETE FROM user_profiles WHERE id = ...` | **No** | Hard-deletes the person; loses history / breaks FKs |
| `DELETE FROM user_roles WHERE user_id = ...` | **No** | Hard-deletes assignments; no audit trail |
| `UPDATE user_roles SET removed_at = now() WHERE user_id = ... AND removed_at IS NULL` | **Yes** | Soft-remove; profile stays |

**What to build**

```http
DELETE /api/users/:userId
```

Server behavior:

1. Require `manage_users` permission.
2. Block removing yourself.
3. Block removing a superadmin.
4. Set `removed_at` on **all active** `user_roles` for that user.
5. Leave `user_profiles` untouched.
6. Afterward, that user no longer appears in `GET /api/users` (no active roles).

**Database reminder** (`supabase/schema.sql`):

```text
user_roles (
  id, user_id, role_id, assigned_by, assigned_at,
  removed_at   -- NULL = active, timestamp = soft-removed
)
```

**How to verify**

1. Note a user’s id and open their `user_profiles` + `user_roles` rows in Supabase.
2. Remove them from `/admin/users`.
3. Confirm: profile row still exists; their `user_roles` rows have `removed_at` set; they disappear from the table after refresh.

---

### Task 4 — Confirm dialog + optimistic remove with rollback

**Goal:** Removing a user must feel fast and safe: ask for confirmation first, update the UI immediately, and undo the UI change if the API fails.

**Part A — Confirm dialog**

- Clicking trash must **not** call the API immediately.
- Show an `AlertDialog` (or equivalent) explaining that roles will be soft-removed and the profile is kept.
- Only call `DELETE /api/users/:userId` after the admin clicks **Remove / Confirm**.
- Cancel closes the dialog with no API call.

**Part B — Optimistic UI**

Optimistic update means: assume success and update the UI **before** the server responds.

1. Before the request: save a snapshot of the current `users` array.
2. Immediately remove that row from local state (table updates right away).
3. Then send `DELETE /api/users/:userId`.

**Part C — Rollback on failure**

If the API returns an error (network failure, 403, 500, demo-mode block, etc.):

1. Restore the snapshot → the row reappears.
2. Show an error toast.
3. Do **not** leave the table in a lying “already removed” state.

If the API succeeds:

1. Keep the row gone.
2. Show a success toast.

**Flow diagram**

```text
Click trash
   → Open confirm dialog
        → Cancel: do nothing
        → Confirm:
             1. snapshot = users
             2. users = users without this row   (optimistic)
             3. DELETE /api/users/:id
                  → OK: toast success
                  → FAIL: users = snapshot + toast error  (rollback)
```

**How to verify**

1. Confirm dialog appears; Cancel does not remove anyone.
2. Confirm removes the row immediately (no waiting spinner on the whole table).
3. Simulate API failure (e.g. disconnect network, or try removing yourself / a protected user) → row returns and an error toast shows.

---

## Getting Started

---

## Getting Started

### Prerequisites

- Node.js 18+
- A free [Supabase](https://supabase.com) project

### Setup

```bash
# 1. Clone the repo
git clone <your-fork-url>
cd worklo

# 2. Install dependencies
npm install

# 3. Configure environment variables
cp .env.local.template .env.local
# Edit .env.local and fill in your Supabase credentials (see below)

# 4. Run the database schema
# Go to Supabase dashboard → SQL Editor → paste and run supabase/schema.sql

# 5. Start the development server
npm run dev
# App runs at http://localhost:3000
```

---

## Environment Variables

Copy `.env.local.template` to `.env.local` and fill in the values.

### Required

| Variable | Description | Where to find |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL | Dashboard → Settings → API |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY` | Supabase anon/publishable key | Dashboard → Settings → API |
| `SUPABASE_SERVICE_ROLE_KEY` | Service role key for server-side ops | Dashboard → Settings → API |

### Optional

| Variable | Description |
|---|---|
| `NEXT_PUBLIC_APP_URL` | Frontend URL (default: `http://localhost:3000`) |
| `NEXT_PUBLIC_DEMO_MODE` | Set `true` to enable quick-login demo buttons |
| `SETUP_SECRET` | Secret for first superadmin setup at `/admin/superadmin-setup` |
| `CRON_SECRET` | Secret for scheduled cron jobs |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` | SMTP config for invitation emails |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | Upstash Redis for API rate limiting |
| `ENABLE_RATE_LIMIT` | Set `true` to enable rate limiting |
| `LOG_LEVEL` | Logging verbosity: `debug`, `info`, `warn`, `error` |

---

## Scripts

```bash
npm run dev          # Start development server (http://localhost:3000)
npm run build        # Production build
npm start            # Start production server
npm run lint         # Run ESLint
npm run lint:fix     # Auto-fix lint issues
npm run format       # Prettier formatting
npm run format:check # Check formatting without writing
npm run test         # Run Vitest unit tests
```

---

## Project Structure

```
worklo/
├── app/
│   ├── (main)/              # Authenticated routes with shared layout
│   ├── admin/               # Admin panel (users, roles, setup)
│   │   └── users/           # Users table + pending approvals
│   ├── api/                 # API route handlers (24+ categories)
│   │   ├── accounts/
│   │   ├── admin/
│   │   ├── analytics/
│   │   ├── projects/
│   │   ├── tasks/
│   │   ├── time-entries/
│   │   ├── workflows/
│   │   └── ...
│   ├── accounts/            # Client account pages
│   ├── dashboard/           # Main dashboard
│   ├── login/               # Authentication
│   ├── onboarding/          # Initial setup flow
│   ├── layout.tsx           # Root layout with providers
│   └── globals.css
├── components/              # Reusable UI components
│   ├── ui/                  # Radix UI wrappers (button, dialog, etc.)
│   ├── dashboard/           # Dashboard widgets
│   └── onboarding/          # Invitation and setup components
├── lib/
│   ├── auth.ts              # Supabase auth helpers
│   ├── rbac.ts              # RBAC module
│   ├── permission-checker.ts # Hybrid permission validation
│   ├── permissions.ts       # Permission definitions
│   ├── supabase.ts          # Supabase client setup
│   ├── hooks/               # Custom React hooks (useAuth, etc.)
│   ├── services/            # Business logic services
│   ├── email/               # Email templates
│   └── contexts/            # React context providers
├── supabase/
│   ├── schema.sql           # Full database schema
│   └── seed-roles.sql       # Default roles and departments
├── .env.local.template      # Environment variable template
├── next.config.mjs          # Next.js config (security headers, optimizations)
├── tailwind.config.js       # Tailwind config
└── tsconfig.json
```

---

## Architecture Notes

### Authentication

Supabase Auth handles JWT-based authentication with automatic session refresh. Server-side routes use the service role key via `@supabase/ssr`.

### RBAC (Role-Based Access Control)

Permissions are fully dynamic — roles are created and managed through the admin dashboard rather than being hardcoded. The system supports:

- **Superadmin** — detected via `is_system_role` flag, bypasses all permission checks
- **Unassigned** — users pending role assignment are redirected to `/welcome`
- **Custom roles** — scoped to departments with configurable permission sets
- **Permission context** — checks can be scoped to a specific project, account, or department

Key files: `lib/rbac.ts`, `lib/permission-checker.ts`, `lib/permissions.ts`

### Database

All tables use Row-Level Security (RLS). Service role key bypasses RLS for server-side operations. Soft deletes use `removed_at` timestamps for audit trails. UUID primary keys throughout.

### API Patterns

All API routes live under `app/api/` using the Next.js App Router convention. Responses follow a consistent JSON structure. Rate limiting is optionally backed by Upstash Redis.

### Performance

- Dynamic imports with `Suspense` boundaries for code splitting
- SWR for client-side caching and revalidation
- Standalone Next.js output for optimized deployments
- Optimized package imports for Lucide, Radix UI, and Recharts

---

## Deployment

The app is configured for standalone output (`output: 'standalone'` in `next.config.mjs`), making it suitable for Docker or Vercel deployments.

```bash
npm run build
npm start
```

For Vercel, connect the repo and set the environment variables in the project settings.
