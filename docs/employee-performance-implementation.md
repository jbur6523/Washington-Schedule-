# Employee Schedule performance and release checks

This change covers Schedule, View My Schedule, Time Card's Cover/Switch flow and Staff. The two production migrations were applied and verified before the application rollout. Their filenames use the versions recorded by Supabase.

## Release order

1. Verify the production build. The release uses Next.js 16.5.3, which cleared the security warning emitted by 16.4.1. The separate React 18 deprecation warning remains.
2. Test both migrations against a representative staging schema in order. First apply `supabase/migrations/20261231050102_employee_cover_switch_transactions.sql`, then `supabase/migrations/20261231050104_employee_directory_projection.sql`. Keep the internal `employee_cover` schema out of the HTTP API's exposed schemas.
3. Verify authenticated discovery of the four public RPCs and the read-only `employee_staff_directory` view after the API schema refresh. Use two linked employees, an unrelated department and a user without access. Confirm direct contact access and unclaimed contact masking under the caller's RLS policies. Old clients can still use the original table policies. The improved write guarantees apply to the new RPC paths.
4. Release the application after those checks. Confirm old tabs refresh to the new assets. If the application needs to roll back, restore the prior application build first. Retain the compatible wrappers and receipts while clients may still be using them. Review the replacement decision function and dependencies before any database rollback. Never replay an ambiguous write using a second path.

## Application behavior

| Area | Changes and limits |
| --- | --- |
| Startup | `src/app/page.tsx` resolves the initial employee tab before hydration. `src/lib/schedule/load-active-schedule.ts` reads the active pointer, timezone and version together. The recent window begins yesterday in department time and includes future shifts. The empty-window fallback still retrieves the last available day. |
| Cached navigation | `src/app/app-client.tsx` owns the verified employee session, filters, expansion and scroll offsets. `use-active-schedule.ts` retains the snapshot across tab changes, coalesces pending changes and refreshes affected feeds. A 60-second visible safety check, resume and reconnect handle missed changes. A failed schedule read clears the snapshot and invalidates cached directory contacts. There is no persistent employee cache. |
| History | Show past days loads 14 prior calendar days. Each earlier request adds a half-open date range with stable date, stored start and ID ordering. The loader checks the active pointer again after pagination or backfill. Full-version refreshes can discard previously hidden history. Active overrides and shortages still cover their original scope to preserve moves, removals and shortage-only dates. |
| Schedule cards | `src/components/DayScheduleCard.tsx` memoizes cards with stable toggle callbacks. Collapsed cards avoid computing availability actions. Lead display hours and ordering apply to schedule and linked shifts. `CurrentShiftStatusSummary.tsx` reads the latest matching status for the current reporting window. The official vent reading remains independent. |
| Personal views | `src/components/EmployeeShiftScreens.tsx` loads alongside personal data on Time Card or first direct use. The additional entry query filters by the employee and published version. It keeps all their dates to preserve the first eight chronological posting choices, even when some are in the past. My Schedule still checks shift end and switch choices still use Sunday through Saturday. The board groups posts once per changed input. |
| Staff | `src/lib/schedule/use-staff-directory.ts` loads masked contacts only when needed and reuses complete owner-specific titles. Cached contacts expire after 60 seconds and clear on backgrounding, contact changes and failed schedule verification. `StaffDirectory.tsx` filters the full roster locally using the existing 11 chips and renders 100 matches at a time. There is no new text-search field. |

## Write safety

- `use-shift-action.ts` locks immediately on a tap and reconciles before another attempt. Posting, including manual dates and Both, uses one `post_shift_requests` call. Posting and offer creation use scoped retry receipts. A stale draft cannot reopen a newly cancelled or resolved request. Reopening requires the exact inactive revision.
- `cancel_shift_request` requires an active owned row at the expected revision. `submit_shift_offer` and acceptance verify assignment validity and membership. The decision function locks the parent before its offers, resolves the selected request, and cancels its other pending offers on acceptance. The roster is unchanged.
- **Both remains two independent requests.** Competition is serialized within a request. Acceptance of coverage does not implicitly cancel a separate switch request for that same assignment. This preserves the existing rule and means separate parents can still have separate winners. Changing that rule requires a business decision.
- Short Shift uses the existing separate `coverage_offers` table and reloads the employee's sent flags. Notification delivery starts after server acknowledgement and retries a transport or server failure once. A delivery error never resubmits the shift action. Delivery remains best effort, with no durable background queue. Monitor growth of the private retry receipt table before choosing a retention period.

## Local validation

- Run the employee suite with `npx vitest run src/lib/schedule src/components/DayScheduleCard.test.tsx src/components/CurrentShiftStatusSummary.test.tsx src/components/StaffDirectory.test.tsx`. All 99 tests passed, covering refresh races, authorization changes, employee-scoped reads, pagination, lead order, status boundaries, duplicate taps, draft revisions, contact expiry and large lists. Scoped ESLint, TypeScript and the production build passed.
- On a seeded **local** Supabase database with the migrations applied, run `supabase/tests/employee_cover_switch_transactions_test.sql` and `supabase/tests/employee_directory_projection_test.sql` using pgTAP. The two suites passed 46 and 10 checks respectively inside rolled-back transactions. The directory suite verifies caller privileges, row parity, masking and department isolation.
- `node scripts/employee-cover-switch-concurrency-test.mjs` passed eight forced multi-session scenarios. It starts a disposable, socket-only PostgreSQL cluster inside the local Supabase Docker container. Cases include simultaneous posts, competing decisions, cancellation, deactivation, loss of membership and assignment removal.
- In five local read-only `EXPLAIN (ANALYZE, BUFFERS)` comparisons under authenticated employee RLS, the previous three entry pages returned 1,014 rows and took a median **324.0 ms** summed per run. The employee-filtered query returned 51 rows in **18.5 ms**. Median shared buffer hits fell from 31,262 to 2,408. The queries joined staff and used identical date/start/ID ordering. These SQL timings exclude REST serialization, auth and transfer.

## Mobile browser comparison

The measurements below were taken on the employee changes before the framework update. The release build passed the same employee tests on 16.5.3.

Five runs per build used a local production server, Chromium 156, 390 × 844 viewport, 2× pixel density, 4× CPU slowdown, 4 Mbps and 100 ms configured latency. The synthetic fixture contained 3,072 entries, 47 personal shifts and 67 directory profiles. The comparison reran the previous build under the same harness. These medians reflect a browser simulation with local authorization and REST fixtures. They exclude real Supabase latency, real subscriptions, actual device thermals and live push delivery.

| Interaction | Previous median | Final median |
| --- | ---: | ---: |
| Cold Schedule usable | 1,807 ms | 1,501 ms |
| Warm reload usable | 830 ms | 572 ms |
| First contentful paint, cold | 456 ms | 452 ms |
| Night / All / Day | 19 / 25 / 26 ms | 18 / 28 / 27 ms |
| Expand / collapse a day | 25 / 28 ms | 26 / 28 ms |
| Time Card menu | 29 ms | 30 ms |
| Cover/Switch after 440 ms in menu | 1,715 ms | 24 ms |
| Schedule after Cover/Switch | 552 ms | 34 ms |
| My Schedule after Cover/Switch | 1,689 ms | 28 ms |
| Schedule after My Schedule | 529 ms | 24 ms |
| First Staff visit | 238 ms | 208 ms |
| Cached Staff visit | 216 ms | 68 ms |
| First history display | 1,789 ms for 193 days | 439 ms for 18 days |
| Hide history | 513 ms | 23 ms |

An immediate Cover/Switch tap took 287 ms and a standalone first My Schedule took 310 ms after a warm reload. The next history window added 14 days in 452 ms. Staff filters took 20 ms to narrow and 42 ms to restore. First Staff open varied between batches, with 251 ms in the preceding build, so a first-visit improvement is inconclusive. The 100–200 ms target applies to primed tabs.

Cold REST reads fell from 13 to 10. Initial compressed JavaScript fell from 250,613 to 241,038 bytes, with 14,668 bytes deferred to personal views. Personal data including Time Card prefetch fell from 14 GETs and 188,686 compressed bytes to 6 GETs and 2,271 bytes. The six reads include the version check, personal rows, two offer feeds, sent Short Shift flags and exact inactive revisions. Cached Cover/Switch and My Schedule added no reads. Returning to Schedule still issued three side reads. Staff used one read then zero on revisit.

A separate synthetic double-click check used a future personal shift, an inactive revision and a 150 ms injected server delay. One Both RPC was sent. Disabled pending feedback appeared at 29 ms and mock acknowledgement at 228 ms. Six reconciliation reads included no schedule entries. The mock validates browser behavior. The database suites independently exercise transactional outcomes.

## Before wider rollout

- Record p75 and p95 on real employee phones over ordinary and slower cellular service. Measure authorization, first usable date, first versus primed tabs, tap feedback, confirmed write, refresh and notification delivery separately. Avoid names, contact data, request notes and raw signed URLs in traces.
- Recheck publication changes during backfill, missed realtime events, background/resume, daylight-saving boundaries, overnight work, lead-first ordering, moved and removed shifts, and title changes after role or account changes. Test two real staging sessions racing against the same request and verify only one winner.
- Target cold Schedule within 2.5 seconds initially and 2 seconds as a stretch. Check cached tabs within 200 ms and filter, card and pending interactions within 100 ms. Escalate any stale assignment or privacy regression before expanding rollout.
- Authentication consolidation, server streaming, new performance indexes and full list virtualization remain conditional on measured field bottlenecks. The employee optimizations add no direct package dependencies.
