# DFL Logistics Management System (dispatch)

Live at **https://dflimporters.github.io/dispatch/** (GitHub Pages, `main` branch, repo root).
Pushing to `main` deploys; there is no build step.

Separate from the staff portal (`dflimporters/app` → dflhq.com) so it can ship without the
portal's pull-request flow. Both use the same Supabase project (`hzagwndglwhcepsirafi`).

## Pages

| Page | Who | Sign-in |
|---|---|---|
| `index.html` | Landing page: signs in and links to the pages your roles allow (straight through if only one). | any dispatch role |
| `batcher.html` | **Internal Logistics Coordinator** (was "batcher"): builds loads from open shipments, suggested per zone and wave; move/merge/split, truck type, send to the liaison. | Microsoft, `batcher` role |
| `transfers.html` | **Transfer lists** (coordinator): numbered, time-bound lists (TR-DDMM-NN) of items bumped off shipments, Ashenheim → 71. Draft → Sent; print / CSV. | Microsoft, `batcher` role |
| `clerk.html` | **Trucker Liaison** (was "clerk"; hidden from the menu, use the Trucker tab in `batcher.html`): logs trucker calls, locks in a trucker per load (writes ShipVia + LOADNBR). | Microsoft, `clerk` role |
| `picking.html` | **Picking** by load, split by area 1–4, phone/tablet first. Records picked qty per item. | Microsoft, `picker` role |
| `checker.html` | **Checker**: picked vs shipped per shipment line, lowers/zeroes lines, then Confirm Shipment in Acumatica. | Microsoft, `checker` role |

| `admin.html` | **Admin**: users and roles (invite, edit, remove), audit log, load lookup, sync health with run-now. Backed by `admin_*` functions that check the caller has the `admin` role (migration `20261027130000_admin_core.sql`); changes are written to `audit_log`. | Microsoft, `admin` role |

| `measure.html` | **SKU capture**: case barcodes and case dimensions (inches → cubic feet), key items first, phone / tablet first; saves queue on the device if the signal drops. Separate from the old "Volume" used by loads; writes nothing to Acumatica. Migration `20261228090000_sku_capture.sql`. | Microsoft, any dispatch role; measurements `supervisor` / `manager` / `admin` |

| `build.html` | **Build progress** (warehouse racking project): progress per item (count, checklist or percent; add your own), the 3D model, and the plans PDF with download / print. For the project manager and admins. | Microsoft, `projects` or `admin` role |
| `build-dashboard.html` | **Build dashboard**: a miniature 3D model of the fit-out building that fills in as items are built, plus progress, milestones and deadlines. `?k=TOKEN` is the read-only share link for management (no sign-in). | Microsoft, `projects` / `projects_team` / `admin`; or a share link |

### Build progress and the `projects` role

`build.html` does not use `startPage()` (that loads truck types and ship-via codes, which a `projects` user must not read). Data is in `build_items` / `build_checks` / `build_log` (RLS on, no grants; only the `build_*` functions, which need `projects` or `admin`). The 3D model (`warehouse-3d.html`) and the plan PDFs (`plans/*.pdf`) are plain files in this repo, shown in frames on the build page. For a new plan revision, drop the PDF in `plans/` and add its name at the top of `PLAN_FILES` in `build.html`. Migration `20261203150000_build_progress.sql`.

**Build dashboard** (`build-dashboard.html`, drawing code in `build-site.js`): the site model data (building, racks, fences, doors, cameras) is stored in `build_site`, not in this repo. Admins create, replace or turn off a read-only share link from the dashboard (`build_share_*`); `build_public(token)` is the only function open to anonymous visitors and returns progress and the model only (no names, notes, owners or activity). Migration `20261204120000_build_dashboard.sql`.

**Safety:** `dispatch_has_role()` with no argument means "any dispatch role" and is used by ~47 policies and functions (shipments, loads, customers, values). The migration redefines it so "any role" **excludes `projects` and `projects_team`**. If you write a new check that tests `dispatch_roles` directly, list the roles explicitly and never include either.

**Assignments** (migration `20261203190000_build_assignments.sql`): items and single steps can have assignees. People with a login are everyone holding `projects`, `projects_team` or `admin`; people without one (contractors) live in `build_people` and are added by the project manager. An assignee's tick (`build_assign_done`) only marks their own part; the PM (`projects` / `admin`) ticks for anyone and alone decides when an item or step is done. Role `projects_team` ("Project team") is read-only on the build page, can tick its own parts and add notes. No emails are sent; `@name` in a note is only a suggestion box and a highlight in the activity log.

`common.js` / `common.css` are shared by the signed-in pages (top bar with the DFL logo over the system name, tab strip, page title, sign-in gate; logos in `assets/`). Role keys in the database stay
`batcher` / `clerk`; only the visible names changed.

Duties are split on purpose: the batcher builds loads but never picks the trucker; the clerk
picks the trucker but can't change what's on a load (it can send a load back with a reason).

## Load flow

1. **Batcher** builds loads (`draft`) and sends them to the clerk (`ready`).
2. **Clerk** calls truckers, logs the calls, and locks one in (`confirmed`).
3. That queues the load for the **`dispatch-acu`** edge function and returns at once, so the liaison
   can lock in the next load straight away (see **Acumatica write queue**). For each shipment it:
   - checks it's still On Hold/Open with the ShipVia it had at confirmation,
   - sets **ShipVia** and the **load number** (UDF, default `LOADNBR`), takes it off hold,
   - reads it back (it should now be **Open**),
   - and stops. It does **not** confirm. The shipment stays Open for picking, and the
     checker step confirms it once the pick has been checked.
4. The load ends `done`, or `partial` if any shipment was refused (changed in Acumatica) or
   failed. Failed ones can be retried by the clerk; refused ones are moved by the batcher.

Load number: **`L-MMDD-AM-NN`** (e.g. `L-0928-AM-03`), next free sequence per date and wave.
Only drafts can change wave, so a number that reached Acumatica never changes.

BATCHnn placeholders are no longer needed: a shipment still carrying one counts as unloaded.

## Pickup time

Each load has one pickup time (`loads.pickup_at`, a real timestamp, so a Friday load collected Sunday is just a later
date). The coordinator asks the trucker right after batching and enters it on the load's **Trucker** tab
(`batcher.html`; day defaults to today, Today / Tomorrow / Sunday shortcuts). Batcher, clerk, supervisor, manager and
admin can set it (`dispatch_set_pickup`, null clears it) until the load is closed; every change is a `load_events`
row (`kind = 'pickup'`, detail from/to). Sending a load to the liaison without one asks "send anyway?".

It only sorts and warns, never blocks. Picker and checker order loads by it (today's and overdue first, then later days,
then none) with Due / overdue badges from `PICKUP_SOON_MIN` (120 min) before the time, and a nudge on the open load when
items are still to pick or check. Admin Overview has a pickup column, sort and "at risk" strip, plus `pickup_late` /
`pickup_soon` exceptions; Spot checks and Load query show it with its history. Load sheets and Invoicing show it.
Shared helpers (`pickupTag`, `pickupCmp`, `pickupState`, `pickupLabel`) are in `common.js`.
A bay-arrival time (QR scan) is planned separately and will fill the arrival time on the same pages.
### Loading-bay arrival (QR)

A QR code in the bay opens `driver/bay.html` (no accounts). The trucker picks their name (Ship Via) from truckers with an open load, then taps **Arrival** or **Departure**; both buttons are always shown. The phone position is checked against the bay circle (**strict**: outside `bay_settings.radius_m`, no location, or a fix worse than 100 m is refused with "ask the checker or supervisor"). Arrival stamps `loads.bay_arrived_at` on every open, not-yet-collected load of that trucker (one scan covers several loads); departure stamps `bay_left_at`, and a departure with no arrival is accepted and flagged (`bay_scans.flag = no_arrival`). Every press is a `bay_scans` row (including refused ones, with the distance); every load change is a `load_events` row (kind `bay`).

Admin **Loading bay** tab: switch it on/off (off by default: truckers see "not switched on"), **Calibrate bay** (stand in the bay on a phone; saves only a fix of 30 m or better), **Test from here**, radius (starts at 500 m), the printable QR, recent scans. Checker and admin (Load query) can mark a truck arrived/left by hand (`bay_mark`) when a phone or location fails.

The arrival clears the pickup warnings: `pickupState` returns `here`, the badge reads "Due 3:30 PM · here 3:12 PM", the admin `pickup_late` exception stops, and while the bay is switched on it also flags a finished load whose truck never arrived. Not yet built: plate master list, notification strip.

## Picking and checking

1. A load can be picked once its trucker is locked in (`done`/`partial`). The pick list is
   consolidated per item across the load's shipments (`dispatch_pick_list`), split by area
   (`pick_area_of`: per-item list, else a placeholder by item class).
2. Pickers record what they picked (`pick_lines`, never more than the load needs) and mark each
   area done (`pick_area_status`).
3. The checker sees each item with its customers beneath and sets what goes out on each
   shipment line (`check_lines`; only lowering is allowed).
   The default splits a short pick over the shipments in order, shortfall on the last ones.
4. **Confirm in Acumatica** queues `dispatch-acu` `check_confirm` (a progress bar shows it
   working; the checker can leave the screen): lowers or deletes lines, sets
   Control Qty, Confirm Shipment, reads it back. `loads.check_status` ends `confirmed` or `partial`.
   Live loads need `DISPATCH_LIVE_CHECKER=on` as well as `DISPATCH_LIVE_WRITEBACK=on`.

## Acumatica write queue

`apply` and `check_confirm` only mark the load (`loads.write_requested_at` /
`confirm_requested_at`) and start a background drain. One drain per Acumatica target holds the
lease and works through the queue oldest first in one Acumatica session, writing each
shipment's result as it goes; the pages poll that for their progress bars. Cron job
`dispatch-acu-drain-1min` drains anything left over (and does nothing when the queue is empty).
A load cut off mid-write is set to `partial` by the next drain so it can be retried.

## Transfers

See `docs/transfer-cycle.md` for the daily cycle. Lists (`transfers.html`, coordinator role) are built from
**open sales orders**, not shipments (`dispatch_transfer_preview`):

- Safety net: orders created up to 12 h before the previous cut-off that aren't on any earlier list (late sync) are carried in and flagged "late".
- Orders created since the previous list's cut-off (no earlier list: last 24 h; a fixed number of hours can be chosen) with status Open / Back Order; items summed,
  less on hand at 71 = need. Suggested = need + extra %. Ashenheim decides what it can send.
- Orders whose Ship On date is more than 48 h past the cut-off are left out unless "Include" is ticked, and are
  always flagged (on the page and in the saved snapshot).
- Pallets from `item_pallet_sizes`; containers estimated from pallets (pallets per container is a page setting, default 18).
- Items can be added by hand (`dispatch_transfer_add_item`, or in the preview before Build).
- **Build** saves a numbered draft (`transfer_lists` / `transfer_lines`) and a snapshot of the orders in the cycle
  (`transfer_list_orders`). **Mark sent** freezes it; **Mark received at 71** (transfer up and released in Acumatica)
  opens batching. Items on a sent, unreceived list show as in transit.
- `batcher.html` reads `dispatch_transfer_cycle`: it shows the latest cycle, blocks Suggest/Add-to-load until the transfer is
  received, and by default lists only shipments of the cycle's orders (others are tagged "not in cycle").
- Not built yet: writing the Acumatica Transfer Order (TR) from a sent list, and reading received from Acumatica.

## Live line items

Production's SO-Shipment GI has no lines, so `dispatch-acu` `sync_live_lines` reads Open/On Hold
shipments' lines through the REST Shipment entity every 5 minutes (cron
`dispatch-live-lines-5min`, authorised by the Vault secret `dispatch_cron_token`), into
`shipment_lines` (env `live`) and `shipments.shipment_value`. Needs the `ACU_LIVE_*` login.

## Rules

- **Outbound only**: `operation = 'Issue'` and not an `RC` order. Returns are excluded.
- **Loadable**: On Hold/Open, no real ShipVia (empty or BATCH), not already on a load.
- **Drop** = one customer stop. **Max 10 drops per truck.**
- **Best fit** = fewest trucks meeting both volume and drops, then the smallest total capacity.
- **Suggested wave**: AM if created before 8am Jamaica on the load date (or dated earlier),
  else PM. Only a suggestion; the batcher sets it.
- **Fill** (Overview) compares shipped qty with what was still *owed*.

## TEST vs live

Both signed-in pages have a Test/Live switch (remembered per device).

- **Test**: shipments come from `shipments_test`, pulled from the test target by
  `dispatch-acu` (`sync_test`, the "Pull fresh TEST data" button). The trucker list is cut down
  to a few long-standing truckers that exist in TEST (`TEST_TRUCKERS` in `common.js`).
  The secret `DISPATCH_TEST_TARGET` picks the target:
  - `test` (default): the 2024R2 **TEST** tenant. Refuses unless `ACU_SHIPVIA_TENANT` is exactly `TEST`.
  - `sandbox26`: the **2026R1 sandbox** (`dflimporters-sandbox-26-1.acumatica.com`, tenant
    `DFL Importers`). Same API login unless `ACU_SANDBOX_USERNAME/PASSWORD` are set.
    Blocked for now: a Shipments customization fails on 2026R1 (see `acu-probe`).
- **Live**: shipments come from `shipments`. Loads can be built, but writeback is refused until
  the `DISPATCH_LIVE_WRITEBACK=on` and `ACU_LIVE_USERNAME/PASSWORD/TENANT` secrets are set.

Test and live loads never mix (`env` column on every load table).

**Acumatica API limits.** Production allows 6 concurrent requests and 150 per minute; the
sandbox allows 1 and 50. `dispatch-acu` runs one job at a time per target (lease in
`acu_leases`; a second job waits up to a minute, then reports "busy"). It also spaces its calls
(1.0 s apart on production and TEST, 1.3 s on the sandbox).

## Data (Supabase)

| Table | Source | Refresh |
|---|---|---|
| `shipments` | Acumatica GI `SO-Shipment` (production) | `sync-shipments`, every 5 min, ~5am–8pm Jamaica |
| `shipments_test` | TEST tenant, REST `Shipment` entity (the TEST API user can't see the GI); customer names joined from `customers` | `dispatch-acu` `sync_test`, on demand |
| `shipment_lines` | Items per shipment (item, description, UOM, ordered vs shipped, value) for the expandable rows. TEST: filled by `sync_test`. Live: no source yet (the GI has no lines). | with the TEST pull |
| `dispatch_test_orders` | Log of real orders copied into TEST by `dispatch-test-seed` (test volume) | by hand |
| `ship_via_codes` | Acumatica GI `SO-ShipViaCode` | `sync-ship-via-codes`, hourly |
| `truck_types` | Maintained by hand (Van 120, 5 Ton 400, 10 Ton 800, 12 Ton 900) | — |
| `dispatch_roles` | Who is a `batcher` / `clerk`. Granted by hand in SQL. | — |
| `loads`, `load_shipments`, `load_events` | Written only through the `dispatch_*` functions and `dispatch-acu` | — |
| `pick_areas`, `pick_area_classes`, `pick_area_items` | Which warehouse area (1–4) picks an item: per-item override, else by item class (`pick_area_of()`). Class rules are a **placeholder** until the warehouse manager's mapping arrives. | by hand |
| `load_gone_shipments`, `gone_pending` | Shipments that vanished from Acumatica after going on a recent live load. `_flag_gone_shipments()` (cron `dispatch-gone-shipments-1min`) snapshots what was on them; pickers, checkers, Invoicing and the check-off sheet show it, Confirm is blocked until a supervisor clears it (`dispatch_gone_ack`). Migration `20261123140000_shipment_gone_guard.sql`. | cron, 1 min |
| `acu_leases` | One Acumatica job at a time per target (see API limits above) | by the edge functions |

Schema and functions: `supabase/migrations/`. Edge function source: `supabase/functions/`.
These are deployed by hand; the other edge functions and cron jobs exist only in Supabase:
- `dispatch-acu`: the pages' route into Acumatica.
- `dispatch-test-seed`: test volume.
- `acu-probe`: a read-only sandbox check. Call it with POST and header `x-test-token`.
- `dispatch-sub`: item substitution from the Invoicing page. For each customer on a checker's substitution flag it makes a
  separate SO, releases it from credit hold, creates the shipment, sets the load's Ship Via, confirms it, and puts it on
  the same load (`substitutions` table, `_substitution_join_load`). Each step is recorded so a failure resumes where it
  stopped. TEST works now; live stays refused until `DISPATCH_LIVE_WRITEBACK` and `DISPATCH_LIVE_SUBSTITUTION` are `on`.
- `dispatch-acu` `cancel_shipment`: Admin page → Load lookup → "Cancel shipment" (supervisor / admin only). Acumatica can't
  cancel a shipment, so this deletes it there (On Hold / Open only, on a load that isn't confirmed), then records what was
  on it (`_cancel_shipment_done`) so the pickers, checker and Invoicing see what to take back. Needs the function redeployed
  after any edit: `supabase functions deploy dispatch-acu --no-verify-jwt`.
- `acu-sub-probe`: TEST-only probe used while building the above (`get` is read-only; `create_so`, `ship_so` and
  `confirm_shipment` write to TEST). Delete it once substitutions are live.

The load tables are read-only through RLS for anyone with a dispatch role; every change goes
through a `security definer` function that checks the caller's role and the load's status.

Grant a role:

```sql
insert into dispatch_roles (user_id, role)
select id, 'clerk' from auth.users where email = 'someone@dflimporters.com';
```

The person must have signed in once (on dflhq.com or here) so they exist in `auth.users`.

## Sign-in

Microsoft SSO through Supabase. Azure only redirects to the Supabase callback, so nothing
changes there; this site's URL (and `http://localhost:3000`) are in Supabase's Redirect URLs.
Sessions are **not** shared with dflhq.com.

Nothing is readable anonymously: the old load board and its anon policies were retired 2026-10-07.

## Working on it

Serve the folder locally (`npx http-server . -p 3000 -c-1`, or the `dispatch` entry in
`.claude/launch.json`) and open it; don't use `file://`. Test with the switch on **Test**.

The menu is one list (`MENU` in `common.js`): add a new page there. It is a side column on screens 1280px and wider
and slides out on tablets and phones.
The top bar's **Tools** button (`TOOLS` in `common.js`) opens a small job in a panel over the current screen. It is off
on the live site until `SKU_CAPTURE_READY` is switched on, when `measure.html` is merged.

`node preview/build.js` writes `preview/out/preview.html`: the Home, Coordinator, Sales Orders, Picking and Checker screens with made-up data
(`preview/fake.js`, no database or sign-in), switchable by screen size, role, light / dark, and new vs `origin/main`.
