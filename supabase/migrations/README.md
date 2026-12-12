# Skylite database migrations

Plain `.sql` files, applied in ascending filename order. There is no migration
tracking table: the chain is designed to be replayed from `00001` against an empty
database, and every file from `00014` onward is written to be re-runnable.

## The chain

| File | What it does |
| --- | --- |
| `00001_core_schema.sql` | `households`, `members`, `events`, `tasks`, `task_completions`, `lists`, `list_items`, `household_invites`; `handle_updated_at()` |
| `00002_rls_policies.sql` | Enables RLS on the core tables; defines `get_user_household_ids()` and `is_household_admin()`; the base policy set |
| `00004_rewards.sql` | `rewards`, `reward_redemptions` + policies |
| `00005_device_links.sql` | `device_links` (wall-display pairing) + policies |
| `00006_meals_recipes.sql` | `recipes`, `meals` + policies |
| `00007_media_albums.sql` | `albums`, `media` + policies |
| `00008_push_notifications.sql` | `push_subscriptions`, `notification_preferences`, `sent_notifications`; `events.reminder_minutes` |
| `00009_magic_import.sql` | `imports`, `import_items`, `email_forwarding` + policies |
| `00010_synced_calendars.sql` | `synced_calendars`, `synced_events` + policies |
| `00010b_synced_calendars_unique.sql` | Unique constraint the Google callback upsert needs |
| `00011_security_fixes.sql` | Moves OAuth tokens to `synced_calendar_tokens` (RLS, no policies); drops the open invite-by-token policy; adds `households.parental_lock_pin_salt`; adds `deduct_stars()` |
| `00012_two_way_sync.sql` | Write-back columns, `outlook` provider, `sync_conflict_log` |
| `00012b_conflict_log_rls.sql` | SELECT policy for `sync_conflict_log` |
| `00013_instacart_integration.sql` | `instacart_connections`, `instacart_exports`, enum `instacart_export_status` |
| `00014_walmart_rebrand.sql` | **Renames `instacart_*` to `walmart_*`.** See "Chain repair" below |
| `00015_storage_buckets.sql` | Creates the `media` and `imports` storage buckets + first-cut policies |
| `00016_media_bucket_private.sql` | Makes `media` private |
| `00017_kroger_service_type.sql` | `walmart_connections.service_type` + unique index for the 3-column upsert |
| `00018_drop_old_connection_unique.sql` | Drops the superseded 2-column unique index |
| `00021_mobile_push.sql` | Expo/mobile columns on `push_subscriptions` |
| `00022_account_deletion.sql` | `members.deleted_at`; `get_user_household_ids()` learns to skip soft-deleted members |
| `00023_app_config.sql` | `app_config` (min app version, feature flags); readable by everyone, service-role writes |
| `00024_performance_indexes.sql` | Bulk index pass |
| `00025_google_drive_import.sql` | `google_drive_connections`; `google_doc` import source |
| `00026_multi_member_events.sql` | `event_members`, `task_members` junction tables |
| `00027_google_photos.sql` | Google Photos token columns on `google_drive_connections` |
| `00028_google_photos_references.sql` | Google Photos reference columns on `media` |
| `00029_premium_tier.sql` | `households.is_premium` |
| `00030_rls_privilege_hardening.sql` | **Security.** Four critical fixes + `SECURITY DEFINER` hardening. See below |
| `00031_rls_integrity_and_indexes.sql` | **Security + perf.** Cross-household injection fixes, index hygiene, policy rewrite |
| `00036_policy_role_scoping.sql` | **Security (defence in depth).** Scopes 65 `TO PUBLIC` policies to `authenticated`; direct cost-sign check in `deduct_stars`; revokes `anon`'s SELECT/DELETE on `households`. See below |
| `00037_parental_lock_web.sql` | **Security (exploited).** The web parental lock shipped `households.parental_lock_pin_hash` + `_salt` to the browser and compared the PIN client-side. Revokes both columns from `anon`/`authenticated` at the column level, CHECKs the digest bcrypt-or-null, and clears legacy PBKDF2 rows. See below |
| `00038_star_economy_integrity.sql` | **Security (exploited).** Star amounts were client-supplied on both balance tables. Derives `task_completions.stars_earned` from `tasks.star_value` and `reward_redemptions.stars_spent` from `rewards.star_cost`; makes recorded redemption amounts immutable; bounds `tasks.star_value`. See below |
| `00039_scheduled_jobs.sql` | **Unblocks deployment.** Moves the three `/api/cron/*` schedules out of `vercel.json` (which the Hobby plan rejected, freezing production for 168 days) into `pg_cron` + `pg_net`. Adds `cron_job_runs`, `cron_dispatch()`, `cron_settle_runs()`, `cron_job_health`. See below |
| `00040_purge_cron_history.sql` | **Disk I/O.** Purges `cron.job_run_details` older than 7 days and schedules `skylite-purge-cron-history` daily to keep it there. See `docs/ops/supabase-io-runbook.md` |
| `00041_events_reminder_index.sql` | **Disk I/O.** Partial index `idx_events_reminder_start` for the notifications cron query. Build it `CONCURRENTLY` by hand on production first (runbook) |
| `00042_drop_duplicate_recipes_index.sql` | **Disk I/O.** Drops `idx_recipes_household_id` only when it is identical to `idx_recipes_household`; otherwise skips with a NOTICE. Re-run after any re-run of `00024` |
| `00043_notifications_cadence.sql` | **Disk I/O.** `skylite-notifications` every 5 minutes instead of every minute; the route opens each reminder window 6 minutes early, so no reminder is late or skipped. Re-run after any re-run of `00039` |
| `00044_walmart_token_columns.sql` | **Security.** Revokes SELECT on `walmart_connections.oauth_token` and `oauth_refresh_token` from `anon`/`authenticated` with 00037's REVOKE-then-GRANT pattern; no client read them |
| `00045_recipes_source_url.sql` | `recipes.source_url` (nullable, http(s) only, at most 2048 characters) for the web link import (#154). Matches the iPad's local schema v6 |

## Chain repair — `00014_walmart_rebrand.sql`

`00014` originally landed only on the branch `fix/push-notifications-and-meal-plan`
(commit `95bca54`) and was never merged to `main`, while `00017`, `00018` and all
application code (`lists/grocery-actions.ts`, `api/grocery/kroger/callback/route.ts`,
`supabase/functions/kroger-proxy/index.ts`, `packages/shared/src/types/database.ts`)
went to `main` referring to `walmart_connections` / `walmart_exports`.

A fresh replay of `main` therefore failed at `00017` with
`42P01: relation "public.walmart_connections" does not exist`. The file has been
recovered from `95bca54` into the free `00014` slot, with guards added so it can be
re-run. The enum type is deliberately still named `instacart_export_status` —
the original migration did not rename it and the generated TypeScript types still
spell it that way.

## Numbering gaps — all benign

| Gap | Why |
| --- | --- |
| `00003` | Never existed. `00002` and `00004` were authored back to back and the number was simply skipped. |
| `00019`, `00020` | Briefly existed as `00019_account_deletion.sql` and `00020_app_config.sql` (commit `fdaae75`). Commit `b6da6a0` — *"renumber mobile migrations to avoid 00018 collision"* — renamed `00018_mobile_push` → `00021`, `00019_account_deletion` → `00022`, `00020_app_config` → `00023` (and a later `00021_performance_indexes` → `00024`). The old numbers are retired, not missing. |

`00010b` and `00012b` are intentional in-place follow-ups to their base migration and
sort correctly after it.

Do not reuse `00003`, `00019` or `00020`. New migrations continue from `00032`.

## What `00030` and `00031` fix

`00030_rls_privilege_hardening.sql` — CRITICAL:

- **`google_drive_connections` was world-readable.** `00025` created a
  `FOR ALL USING (true) WITH CHECK (true)` policy with no `TO` clause, so it applied
  to `PUBLIC`. Any holder of the publishable anon key could read every household's
  Google `oauth_token`, `oauth_refresh_token` and `photos_oauth_token`. Now RLS with
  no policies at all, plus revoked table privileges — service role only, matching the
  `synced_calendar_tokens` pattern from `00011`.
- **Storage buckets were not household-scoped.** `00015`/`00016` checked only
  `bucket_id`, so any authenticated user could list, download and delete any other
  household's photos and imported documents. Policies are now scoped on
  `(storage.foldername(name))[2]` — **index 2, not 1**: the app writes keys like
  `media/<householdId>/<uuid>.webp` and `imports/<householdId>/<uuid>.pdf`, so
  index 1 is the literal prefix (`media` / `recipes` / `imports`) and index 2 is the
  household UUID.
- **`deduct_stars()` was an unauthenticated privilege escalation.** `SECURITY DEFINER`
  with no `auth.uid()` check, no household match, no validation of the caller-supplied
  cost, and no `REVOKE`, so it was callable as `POST /rest/v1/rpc/deduct_stars` by
  anonymous users. Now guarded, cost-validated, row-locked, and revoked from `anon`.
- **`households.is_premium` was self-grantable.** RLS cannot restrict columns, so the
  column is now protected by column-level `GRANT UPDATE (...)`, which is checked
  before RLS.

`00031_rls_integrity_and_indexes.sql` — HIGH/MEDIUM: cross-household injection through
unvalidated `member_id` / `household_id` / `list_id` in `WITH CHECK` clauses
(`walmart_connections`, `walmart_exports`, `event_members`, `task_members`,
`task_completions`, `reward_redemptions`); a fix for the self-referential (and, at
runtime, infinitely recursive) bootstrap branch of the `members` INSERT policy;
missing indexes on RLS and RPC hot paths; and the mechanical
`(select public.is_household_admin(...))` rewrite.

## What `00036` fixes

Three defence-in-depth gaps surfaced by the first application of the chain to a live
project. None was exploitable; all three were protections resting on something other
than themselves.

1. **65 policies had no `TO` clause**, so they applied to `PUBLIC` — which includes
   `anon`. This is the shape of the `google_drive_connections` leak `00030` fixed.
   `anon` saw nothing only because every predicate routes through
   `get_user_household_ids()`, which returns the empty set when `auth.uid()` is NULL:
   one refactor of that helper away from a real anonymous read of every household.
   `ALTER POLICY ... TO authenticated` leaves `USING` / `WITH CHECK` untouched.
2. **`deduct_stars` never validated the sign of `p_stars_cost`** — zero and negative
   costs were refused only as a side effect of the must-equal-the-reward guard. Now
   checked directly (`> 0`), with the must-equal guard kept, plus a matching
   `CHECK (star_cost > 0)` on `rewards` so the function and the table agree.
3. **`anon` held SELECT + DELETE on `households`** and needed neither. The DELETE was
   already inert (the DELETE policy is `TO authenticated`); both are now revoked.

### Policies deliberately left on `PUBLIC`

Two, and an audit that flags "policies with no `TO` clause" must not scope them:

- `device_links."Anyone can read by pairing code"` — the unauthenticated wall-display
  pairing read. Note that no anon-client call site currently exercises it: today's web
  pairing flow is entirely service-role (`devices/actions.ts` → `createAdminClient()`).
  Left alone because deciding between "the display should use it" and "it should be
  dropped" is a product question; see the note in `00036`.
- `app_config."Anyone can read app_config"` — genuinely read without a session by
  `apps/mobile/components/ForceUpdateModal.tsx` on every logged-out cold start.

The two `"Service role full access to ..."` policies on `synced_calendars` /
`synced_events` were scoped `TO service_role` rather than `TO authenticated`.

## What `00037` fixes

The web parental lock was decorative, in two independent ways.

1. **The PIN digest was shipped to the browser.** `app/(dashboard)/layout.tsx`
   selected the household with `select('*')` and passed the row to a client
   component, so `parental_lock_pin_hash` and `parental_lock_pin_salt` were
   serialised into the RSC payload on every dashboard load, and `pin-dialog.tsx`
   compared the PIN with PBKDF2 in the browser. Any household member — including
   the child the feature restricts — could brute-force a 4-digit PIN offline in
   10,000 guesses.
2. **Nothing was gated.** `isLocked` / `requirePin` / `withPinCheck` had no
   server-side counterpart; every mutation server action accepted every request.

Verification now runs through the RPCs `00032` already added for mobile
(`verify_parental_pin`, `set_parental_pin`) — bcrypt inside the database,
throttled per `(household, caller)`. No new functions are defined here.

What this migration adds is the storage layer `00032` did not cover:

1. **`authenticated` held table-level SELECT on `households`**, which implies
   every column. Removing the digest from the server-rendered payload fixes
   nothing while that stands: a child could read it straight from PostgREST with
   the anon key that ships in the browser bundle, with no RPC call to throttle.
   Now revoked at table level and re-granted column by column, minus the two PIN
   columns.
2. **`authenticated` held column-level UPDATE on the hash** (granted by `00030`),
   so a member could overwrite the household PIN *without knowing the current
   one* — a complete bypass in one call. Same remedy.
3. **A CHECK constraint** makes the column bcrypt-or-null, so a client-computed
   digest cannot be stored even through the service-role client, which holds
   every column privilege and is what the web writes households with.
4. **Legacy PBKDF2 rows are cleared.** `verify_parental_pin` raises `22023` on
   them and pgcrypto has no PBKDF2, so they cannot be migrated in place without
   re-reading hash *and* salt in JavaScript — the exact primitive whose exposure
   is the bug. Scoped to non-bcrypt digests, so it is a no-op against anything
   mobile wrote.

### Interaction with `00036`

`00036(c)` revoked `anon`'s SELECT on `households`. A column `GRANT` here naming
`anon` would silently restore it, and would *not* show up in
`information_schema.role_table_grants` — the view `00036`'s own assertion reads.
The grant is `authenticated`-only for that reason, and `00037` ends with an
assertion block restating the invariant at the column level.

Note that `00036` asserts
`has_table_privilege('authenticated', 'public.households', 'SELECT')`, which is
true when `00036` runs and **false** afterwards, because `00037` replaces that
table-level grant with a column-level one (`has_any_column_privilege` is the
honest check once it has). Forward replay is correct; re-running `00036` after
`00037` will fail that assertion.

### Consequence for callers

`select('*')` on `households` now fails for `anon`/`authenticated` with `42501`,
because Postgres expands `*` at parse time to every column including the revoked
ones — the query dies entirely rather than returning two fewer fields. There was
exactly one such caller, `apps/mobile/contexts/HouseholdContext.tsx`, changed to
an explicit column list in the same PR. `service_role` is unaffected and keeps
table-level SELECT, so the web's admin-client reads are untouched. A repo-invariant
test (`apps/web/src/__tests__/parental-lock.test.ts`) fails the build if a
browser-reachable star select on `households` reappears in either app.

## What `00038` fixes

The first *exploited* hole in the star economy, as opposed to `00030`/`00031`/`00036`'s
defence in depth. `deduct_stars()` is hardened, but it is not the only way to move a
balance: the balance is `SUM(task_completions.stars_earned) -
SUM(reward_redemptions.stars_spent)`, both tables were directly INSERTable by
`authenticated` over PostgREST, and neither had any constraint on its amount column.
Reproduced live under `SET ROLE authenticated` with a spoofed `request.jwt.claims`,
from a balance of 3: a forged `stars_earned: 99999` took it to 100002, and a
`stars_spent: -500` took it to 100502.

1. **Amounts are now derived, not supplied.** A `BEFORE INSERT` trigger on each table
   overwrites the amount from the parent row (`tasks.star_value`,
   `rewards.star_cost`) — the same invariant `deduct_stars` has enforced on its own
   path since `00030`, now on every path including `service_role`, which has
   `rolbypassrls = t` and never evaluates a policy. The RLS `WITH CHECK` asserts the
   same relationship independently, and a `CHECK` constraint bounds the raw domain.
   Derives rather than rejects because the mobile client replays completions from an
   offline queue; a rejection would strand a finished chore.
2. **Recorded redemptions are immutable except for the approval workflow.** `00031`'s
   admin UPDATE policy had no `WITH CHECK`, so `stars_spent` and `member_id` were
   rewritable in place. Only `status` and `approved_by` may change now.
3. **`tasks.star_value` is bounded to 0..100.** Deriving from it is only worth as much
   as it is trustworthy, and task authoring is gated on household membership, not the
   admin role — so it is attacker-influenced input.

### Known remaining paths (not closed by `00038`)

- **Nothing limits how many completions a member inserts.** The once-per-cycle rule
  lives in the web server action, not the database, so direct PostgREST inserts can
  repeat a completion. Still the main way to inflate a balance, now at the task's real
  star value per row rather than an arbitrary amount.
- **Any member can author or re-price a task**, so a child can mint up to 100 stars a
  completion within the bound above. Making `star_value` admin-only is a product
  decision.
- **A direct redemption INSERT skips `deduct_stars`' affordability check** and can push
  a balance negative. Self-limiting (it spends, it does not mint) and caught by
  `approveRedemption`'s balance re-check + auto-reject. The clean fix is to drop the
  INSERT policy entirely and make the RPC the only spend path; no client inserts
  directly today.
- **`ON DELETE CASCADE` from `rewards` refunds** every past redemption of a deleted
  reward. Admin-only; `rewards.is_active` already exists as the soft alternative.

## Scheduled jobs (00039)

The three `/api/cron/*` schedules used to live in `vercel.json`. They no longer do,
and **`vercel.json` no longer exists** — see "Where the crons went" below. They are
now `pg_cron` jobs that call the same routes through `pg_net`.

### Required one-time setup — the jobs do nothing until you do this

`00039` deliberately contains **no secrets and no hostname**. Both are read from
Supabase Vault at dispatch time. Until they are set, every run fails with an
exception in `cron.job_run_details`, and the migration says so with a `WARNING`.

Run this once per project, in the Supabase SQL editor or over `psql` as `postgres`.
Substitute your own values:

```sql
-- 1. The origin the jobs call. No trailing slash. Production and preview differ;
--    change this value alone to repoint every job.
-- 2. The shared secret. It MUST equal CRON_SECRET in the Vercel environment —
--    the route handlers compare it with crypto.timingSafeEqual.
DO $$
DECLARE v_id uuid;
BEGIN
  SELECT id INTO v_id FROM vault.secrets WHERE name = 'skylite_cron_base_url';
  IF v_id IS NULL THEN
    PERFORM vault.create_secret('https://skylite-delta.vercel.app',
      'skylite_cron_base_url', 'Origin the pg_cron jobs in 00039 call.');
  ELSE
    PERFORM vault.update_secret(v_id, 'https://skylite-delta.vercel.app');
  END IF;

  SELECT id INTO v_id FROM vault.secrets WHERE name = 'skylite_cron_secret';
  IF v_id IS NULL THEN
    PERFORM vault.create_secret('<the value of CRON_SECRET>',
      'skylite_cron_secret', 'Must equal CRON_SECRET in the Vercel environment.');
  ELSE
    PERFORM vault.update_secret(v_id, '<the value of CRON_SECRET>');
  END IF;
END
$$;
```

Vault, not `app_config`: `app_config` is readable by `anon` by design (00023), which
is the opposite of what a bearer token needs. Vault encrypts at rest with a key held
outside the database, and `vault.decrypted_secrets` is readable by `postgres` and
`service_role` only — `has_table_privilege('anon', 'vault.decrypted_secrets',
'SELECT')` is false on the live project.

Rotating: update `CRON_SECRET` in Vercel, redeploy, then re-run the block above with
the new value. Repointing at a preview deployment: change `skylite_cron_base_url`
only — nothing is rescheduled.

### Checking that they work

```sql
-- One row per job. This is the thing to look at.
SELECT * FROM public.cron_job_health;

-- Did pg_cron itself run? (An unset vault secret shows up here, not above.)
SELECT jobname, status, return_message, start_time
  FROM cron.job_run_details ORDER BY start_time DESC LIMIT 20;

-- The four schedules, as registered.
SELECT jobname, schedule, active FROM cron.job ORDER BY jobid;
```

Healthy is `failures_24h = 0` and a `last_success_at` inside one cadence of now.
Every failure also emits a `WARNING` to the Postgres log — Supabase Dashboard →
Logs → Postgres — which is where an alert would hang.

A failure is **not** just a non-2xx. `pg_net` follows redirects, so the middleware
bug PR #20 fixed — a cookie-less `/api/cron` request bounced to `/login` — arrives
as `200 text/html`. That is exactly what the first live dispatch returned against
the stale production deployment. The settle pass therefore treats a 2xx whose
content-type is not `application/json` as a failure and names the content-type.

### Where the crons went, and which `vercel.json` mattered

There were two byte-identical `vercel.json` files, at the repo root and at
`apps/web/vercel.json`. The project's Root Directory is `.` (confirmed with
`vercel project inspect skylite`), so Vercel read **only the repo-root file**;
`apps/web/vercel.json` was never loaded by anything. Both are deleted — `crons` was
their entire contents, and the build settings come from the dashboard.

### Local replay

`pg_cron` and `pg_net` do not exist on a stock Postgres image. Every step in `00039`
that needs them is guarded on `pg_available_extensions` / `pg_extension` and degrades
to a `WARNING`, so `00001 → 00039` completes against a bare Postgres 17 container.
The table, both functions and the view are still created; they simply have nothing
to call. Verified — the whole chain plus a second run of `00039` for idempotency.

### One thing 00039 cannot fix

`pg_net` grants `ALL` on `net.http_request_queue` and `net._http_response` to
`PUBLIC`, and `USAGE` on schema `net` to `anon`/`authenticated`. The request queue
transiently holds the `Authorization: Bearer $CRON_SECRET` header. Both objects are
owned by `supabase_admin`, and `postgres` is not a member of it, so `REVOKE` from a
migration prints `no privileges could be revoked` and does nothing. Not reachable
today (PostgREST exposes only `public` and `graphql_public`, and `anon` has no
database login), but **adding `net` to the exposed schemas, or wrapping `net.*` in a
`public` view without `security_invoker`, leaks the secret** — rotate it if either
happens. This is inherent to `pg_net` on Supabase, not to this migration.

## Standing up a fresh project from scratch

1. Create the Supabase project and note its region, project ref and database password.
   The pooler host is `aws-0-<region>.pooler.supabase.com:5432` and the user is
   `postgres.<project-ref>`.

2. Export a connection string:

   ```bash
   export PSQL=/opt/homebrew/opt/libpq/bin/psql
   export DB_URL="postgresql://postgres.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres"
   ```

3. Apply the whole chain in filename order. Stop on the first error:

   ```bash
   for f in $(ls supabase/migrations/*.sql | sort); do
     echo "== $f"
     "$PSQL" "$DB_URL" -v ON_ERROR_STOP=1 -f "$f" || break
   done
   ```

4. Verify the result:

   ```bash
   # walmart_* present, instacart_* absent
   "$PSQL" "$DB_URL" -c "SELECT table_name FROM information_schema.tables
                         WHERE table_schema='public' ORDER BY table_name;"

   # token tables must have RLS on and ZERO policies
   "$PSQL" "$DB_URL" -c "SELECT tablename, count(*) FROM pg_policies
                         WHERE schemaname='public'
                           AND tablename IN ('google_drive_connections','synced_calendar_tokens')
                         GROUP BY 1;"

   # is_premium must NOT appear in this list
   "$PSQL" "$DB_URL" -c "SELECT column_name FROM information_schema.column_privileges
                         WHERE table_name='households' AND grantee='authenticated'
                           AND privilege_type='UPDATE' ORDER BY 1;"

   # deduct_stars must not be executable by anon
   "$PSQL" "$DB_URL" -c "SELECT proacl FROM pg_proc WHERE proname='deduct_stars';"
   ```

5. Optionally load `supabase/seed.sql` (development only — it inserts a demo
   household with no linked `auth.users` rows).

6. Storage buckets are created by `00015`/`00016`; confirm both `media` and `imports`
   show `public = false` in the dashboard.

7. Set the app's environment variables (`.env` at the repo root):
   `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
   `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_DB_PASSWORD`.

### Replaying locally before touching a real project

The chain can be rehearsed against a throwaway Postgres container. Supabase supplies
`auth.uid()`, `auth.role()`, the `storage` schema and the `anon` / `authenticated` /
`service_role` roles; a local replay needs shims for those before `00001` runs. This
is how `00014`, `00030` and `00031` were validated — the production project was gone
by the time they were written, so every assertion in them was checked against a local
Postgres 15 instead.

## Conventions for new migrations

- `NNNNN_short_description.sql`, zero-padded to five digits, continuing from `00032`.
- Idempotent wherever practical: `DROP POLICY IF EXISTS` before `CREATE POLICY`,
  `CREATE INDEX IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, `CREATE OR REPLACE
  FUNCTION`.
- Every policy and grant gets a comment above it saying which behaviour it enables or
  which vulnerability it closes.
- Every `SECURITY DEFINER` function must pin `SET search_path = public, pg_temp` and
  must check `auth.uid()` itself — a `SECURITY DEFINER` function bypasses RLS, and
  PostgREST exposes it as an RPC to `anon` unless EXECUTE is explicitly revoked.
- Policies should name their roles (`TO authenticated`). A policy with no `TO` clause
  applies to `PUBLIC`, which includes anonymous callers — that is exactly how the
  `google_drive_connections` token leak happened.
- RLS cannot express column-level restrictions. Protect billing- or
  security-authoritative columns with `REVOKE UPDATE` + `GRANT UPDATE (col, ...)`.
- A subquery inside a policy expression is itself subject to the referenced table's
  RLS. If the check needs to see rows the caller cannot, put it behind a
  `SECURITY DEFINER` helper (see `get_user_household_ids()` and
  `household_has_members()`) — otherwise the check silently means something else, or
  recurses.
