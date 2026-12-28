# Stock count: build spec (count days 28–30 December 2026)

Status: **design agreed, not built.** This file is the brief for the build session. Read the README first.
This site is served publicly, so never commit book quantities, costs, last year's workbook, bay contents or staff names.

## 1. What it is

Two pages in this repo, on the same Supabase project. It replaces a 111-tab Excel workbook.

| Page | Who | Sign-in |
|---|---|---|
| `count/index.html` | Counters, on the warehouse picking tablets first, phones too (PWA, works offline). Copy the patterns in `driver/`. | None. Join QR or PIN, then pick your name |
| `stockcount.html` | Control desk, computer first, usable on a tablet | Microsoft, new roles (section 9) |

**Not in this version:** writing to Acumatica, AI, barcode scanning, bays in Acumatica. Bays only help us count.

### Sites

| Site | Acumatica warehouse | How | Counts required |
|---|---|---|---|
| 71 | `71` | Tablets, by bay (about 106 bays) | 2 |
| Ash | `ASHENHIEM` (spelled this way) | Paper, typed in at the desk, no bays | 2 |
| Hill Run | `HILL RUN` | Paper, no bays | 2 (assumed, to confirm) |
| Bell | `BELL` | Paper, no bays | 1 |

`2C` goods are physically at Bell and count as `BELL`. `CPARK` is empty. Neither is counted, but both must appear in
the closing checks (section 8) while they still have book stock. All of this is settings, not code: an admin can add
a site, switch it between bays and no bays, and change counts required at any time.

Offsites start Monday morning. 71 starts about midday Monday and runs to Wednesday, with people moving to 71 as offsites finish.

## 2. The rules that matter most

1. **Counters never receive** book quantities, costs, another count's quantities, or how far off a mismatch is. Enforce
   this in the database functions, not by hiding it on the page.
2. **Nothing is lost or overwritten.** Entries are append-only. A correction voids one entry and adds another.
3. **Blank is not zero.** Zero is always typed or tapped ("Not here").
4. **People float.** Nothing may depend on a fixed team, an assignment, or the same phone finishing a bay.
5. **Every rule has a desk override**, with a reason, logged.

## 3. People, not teams

There is no team table. A **device** has a list of **people on it right now**.

- Join: scan the event QR (or type the PIN), then enter **who is on this tablet**. This step can't be skipped.
  Type a name and press Add, once per person; matching names already used in this count are offered as they type, so
  "Kevin" isn't entered three ways. No setup by the desk is needed. The desk can correct or merge names later.
- A "Who's counting?" chip is always at the top. Changing it takes two taps and applies to entries from then on.
- Every entry stores the people and the device at that moment.
- About 10 devices, one per group, but don't enforce a limit.

**Devices:** the picking tablets are the main devices. Supervisors and admins may use their own phones, and any phone is
a backup if a tablet dies.

- A new device waits for the desk to **approve** it and give it a name ("Tablet 4"). The desk can approve tablets ahead of
  time and revoke any device. Revoking stops new counting but still accepts its unsent entries.
- Admin setting `device_approval`: on (default) or off.
- The counter page never uses the tablet's Microsoft sign-in, so whoever is signed in to Picking doesn't matter. People
  are always picked by name.
- After 30 minutes idle, ask "Still counting: names?" so a tablet that changed hands doesn't log the wrong people.
- Design for a tablet in portrait first, then check it at phone width. Large touch targets and number pad.

**Floating situations to support**

| Case | Behaviour |
|---|---|
| Someone joins a bay in progress | Opening it shows "Counting now: names" with **Help them** / **Pick another bay**. Helping adds entries to the *same* count. Helpers see each other's piles from that count. |
| Someone leaves mid-bay | Edit the names. The bay carries on. |
| A group abandons a bay | **Leave bay** keeps what's counted. Anyone can **Carry on** from there. The desk can release it too. |
| Two offline phones start the same bay | On sync, hold the second phone's entries and ask the desk: "Helping (add together)", "Separate count" or "Discard". Never add them silently. |
| Same person does Count 1 and Count 2 | Warn, allow it, and flag it at the desk. Admin setting `overlap_rule`: `flag` (default) or `block`. |

The desk can suggest a bay to a device. It is a suggestion, never a lock.

## 4. Counting a bay at 71

**Count 1** builds the list, because the bays were not pre-scanned.

1. Pick a bay from the list or search. Bays are grouped by aisle, with "needs counting" first.
2. **Add item** → search → enter quantity → Save. The item shows with its piles and total.
3. Quantity is **one number: cases**. Teams work out pallets themselves, so there is no pallet calculator. Label the box
   "Cases", with the item's pack size from the description beside it. Whole numbers only on tablets and phones; the
   desk may enter decimals. Ask "Are you sure?" above a limit set by admins (default 2,000), to catch typing slips.
4. Adding an item already in this count adds **another pile to the same line**, with a notice, never a second line.
5. **Submit bay** shows a summary first. "This bay is empty" is a valid submission.

**Count 2** opens once Count 1 is submitted. It lists Count 1's items with **no quantities**. For each item:

- enter a quantity, or
- **Not here** (records 0), or
- **Wrong item**: pick the correct one and enter its quantity, and/or
- add a note.

They can also **add an item** Count 1 missed. Submit is blocked until every listed item has an answer. The last step
asks "Is there anything in this bay that isn't on the list?"

**Count 3 and later** covers only the disputed items. Show "Please count these again" with no numbers and no hint of
the difference. Group recounts by aisle.

**Damaged stock:** an optional damaged quantity on an entry. It is part of the total, not extra, and is reported separately.

## 5. Settling a line

A line is one item in one bay. A no-bay site has one hidden bay, `ALL`. A line's value in count *n* is the sum of its
non-voided entries in that count. Only submitted counts are considered. Write this as **one SQL function**, used everywhere.

- `counts_required = 1`: final = that count.
- `counts_required = 2`: final = the first value that two counts agree on, exactly. The tolerance setting defaults to 0;
  if it is raised, the final is the later count.
- An item missing from a count is **blank, not 0**, so an item only Count 2 found needs a recount.
- No agreement after 4 counts → status `supervisor`. More counts are still allowed.
- An override sets the final and needs a reason. It stays until cleared, even if more counts arrive.
- The desk can request a recount of a settled line. If the new count equals the current final, it stays settled.
  Otherwise it needs two agreeing counts among those taken **since the request**.
- Changing a site or bay's counts required re-settles its lines straight away.

| Count 1 | Count 2 | Count 3 | Count 4 | Result |
|---|---|---|---|---|
| 10 | 10 | | | Final 10 |
| 10 | 12 | | | Recount |
| 10 | 12 | 12 | | Final 12 |
| 10 | 12 | 10 | | Final 10 |
| 10 | 12 | 11 | | Recount |
| 10 | 12 | 11 | 11 | Final 11 |
| 10 | 12 | 11 | 13 | Supervisor |
| 0 | 0 | | | Final 0 |
| 10 | 0 ("Not here") | | | Recount |
| blank | 5 | | | Recount |
| blank | 5 | 5 | | Final 5 |
| 4 + 6 (two piles) | 10 | | | Final 10 |

These rows are the minimum automated tests. Add tests for override, recount request, voided entries, and late entries.

**Bay status** is derived, never typed: `not started → counting 1 → ready for count 2 → counting 2 → recount → done`, plus `supervisor`.

**Late entries:** if a phone syncs entries into a count already submitted, accept them, re-settle, and alert the desk.

## 6. Finding the right item

Cartons do not carry our Inventory ID. Teams read the label and search by description, among about 3,300 items with
near-identical names. **This is the most important screen.**

- The full item list is stored on the phone, so search is instant and works offline.
- Normalise both sides: lower case, strip punctuation, `12 oz` = `12oz`, `40 x 25` = `40x25`, `½` = `1/2`, `"` = `in`.
- Every typed word must match, in any order, by prefix. Digits also match the Inventory ID and supplier codes in the description.
- Rank by: last year's items for this bay → items already counted in this event → items with book stock at this site
  → active → the rest. Inactive items still show, labelled. Ranking must not reveal quantities.
- Results show the full description over two lines with the size in bold, the ID, and a photo thumbnail if there is one.
- Items that are not Active always sit below Active ones, shaded red with their status shown; counting one raises it
  in Needs attention until the desk confirms it.
- An empty search box shows last year's items for that bay as "Seen here last year". Tapping one opens quantity entry;
  nothing is added until a quantity is saved.

### Can't find it

**Can't find this item** → photo (required, more allowed) → what the label says → quantity. It becomes a line with a
temporary tag (`U-001`) and is counted and recounted like any other item, so teams never wait for an answer.

**Unknown items queue** (desk, for the inventory specialist), showing photo, bay, label text and who found it:

- **It's this item**: search and pick. Moves all its counts to that item. If the item is already in that bay, add the
  two together *within each count*, then settle again. The photo and label text are saved against the item, so later
  searches on that text find it and show the photo.
- **Ask for another photo**: shows on phones as a task for that bay.
- **Not our stock**: excluded, with a reason.

**Wrong item** reports appear in the same queue. **Accept** moves the earlier count's entries to the correct item and
settles again. **Reject** sends both items to recount.

Photos: shrink on the phone to about 1600 px JPEG, upload in the background, and never block counting. Copy `lm-upload`
into a new `sc-upload` function with a private `sc-photos` bucket.

## 7. Control desk (`stockcount.html`)

| Tab | What it does |
|---|---|
| **Board** | Tiles per site; bay grid by aisle coloured by status (with text, not colour only); who is where; each device's last contact and unsent entries |
| **Counts & variance** | A tab per warehouse, laid out by how it is counted: by bay (rows expand to items; switch to **By item** for variance) or a plain item list. **All warehouses** shows each item across sites with offsets. Final, variance units and J$; **Recount** sends every bay holding that item. View only: open a line to change it. |
| **Issues** | Three sections. *Needs attention*: one queue (supervisor lines, collisions, late entries, same-person counts, non-active items, recounts by value, ready for Count 2, bays idle over 30 minutes, devices silent over 15 minutes). *Unknown items*: section 6. *Not found yet*: items with book stock at a site that no one has counted there; clear by finding them or **Confirm zero** with a reason. |
| **Paper entry** | Below |
| **Settings** | Sites, bays, people, join QR/PIN, settings (name, device approval, same-person rule, tolerance, big-number check, large variance check, alert timings, delete a rehearsal), snapshot, activity log |
| **Finish** | Section 8 |

**Bay admin:** add, rename, reorder, merge, and close or reopen. Renaming keeps its counts. A bay with counts can be
closed (excluded, with a reason) but never deleted. Moving a line to another bay is allowed and logged.

**Paper entry**, the main route for Ash, Bell and Hill Run and the backup for 71:

- A keyboard-first grid: item search, Count 1, Count 2, note. Enter moves on and each row saves itself.
- Header: who counted Count 1, who counted Count 2, and a photo of the sheet (optional).
- Accept pasted rows from Excel (`Inventory ID, Count 1, Count 2`). Preview first and list the rows that don't match.
- Unknown items work here too. Mismatches go to recount by the same rules.
- **Print sheets:** for a site, its book-stock items without quantities plus 20 blank rows; for a bay, a blank sheet, or
  Count 1's items without quantities for Count 2. Print site, bay, count number, page x of y, and lines for names and time.

**Snapshot:** copies book quantity (`stock_by_warehouse`) and average cost, class and status (`stock_items_raw`) into the
event for **all** warehouses, and shows the sync time.

- No row in `stock_by_warehouse` means zero.
- That sync does not run during the day on Sundays (Mon–Sat, plus 2am Jamaica daily). Closeouts and the 2C transfer may
  be posted Sunday evening, so the button must **run the sync first, wait for it, then copy**. The sync accepts only the
  cron token, so start it from a `security definer` function the way the existing cron job does.
- Snapshots can be retaken. Keep every version, use the latest, and log it. Counts are never affected.

**Bays are built from scratch** (changed 2026-12: no import from last year's workbook). Setup → Bays adds one or many
(`A08`, or `A01-A07, 1LO-4LO, MT`) and removes one or many. A bay with figures is closed, never deleted.

## 8. Finish

Each site closes separately. Show a checklist, each row linking to what's left:

1. Every bay done or closed with a reason
2. No line in recount or supervisor
3. No unknown items open
4. "Not found yet" is empty
5. No phone reporting unsent entries, and no unresolved collisions
6. Warning only: book stock remains in a warehouse that isn't being counted (`2C`, `CPARK`, others)

Closing locks the site. Reopening needs `stockcount_admin` and a reason.

**Exports (.xlsx)**, always built from finals, never edited by hand:

- **Acumatica upload:** one sheet per warehouse with `Inventory ID | Description | Item Status | Count`, as last year.
  One row per item, IDs as numbers. A switch **Include zeros**, default **on**, adds a 0 row for each item with book stock
  and a final of 0. (Joel is confirming whether Acumatica treats missing items as 0.) Only closed sites export as final;
  otherwise mark the file and sheets DRAFT.
- **Full workbook:** summary like last year's `MainCount`, plus every line with all its counts, people and times,
  overrides, unknown items, damaged stock and the activity log.
- **Backup:** download the full workbook on demand. An hourly download while the desk page is open is off unless
  ticked on that computer (remembered there).

## 9. Data and access

Tables, all prefixed `sc_`, RLS on, no direct writes:

| Table | Holds |
|---|---|
| `sc_events` | One per count, `kind` `live` or `rehearsal`, join code and PIN, settings, open/closed |
| `sc_sites` | Warehouse ID, bays or not, counts required, closed at/by |
| `sc_items`, `sc_book` | Item list and book snapshot for the event. Book and cost are never sent to counters |
| `sc_bays`, `sc_bay_hints` | Bays, and last year's items per bay |
| `sc_people`, `sc_devices` | Names. Device token (store a hash), people now on it, last seen, unsent count |
| `sc_rounds` | Bay + count number: opened, submitted, devices that joined, `full` or `recount` |
| `sc_lines` | Bay + item *or* unknown tag, final, status, override. Unique per bay and item |
| `sc_entries` | Client-made UUID key, round, line, quantity (cases), damaged, people, device, `app` or `paper`, counted at, received at, voided by |
| `sc_unknowns`, `sc_photos`, `sc_aliases` | Unknown items, photos, learned label text |

- **Counters** (anonymous) use a few `security definer` functions: join, sync entries, get state, submit, leave. Each
  checks the device token and that the event is open. Limit PIN attempts. Revoke everything else from `anon`.
- **Sync is idempotent**: sending the same entry UUID twice does nothing. See `lm_sync`.
- **Roles:** `stockcount` (desk: everything except the next line) and `stockcount_admin` (overrides, confirm zero, close or
  reopen a site, settings, snapshot). An existing `admin` does **not** get override automatically: Joel named five people.
  Grant them in SQL and don't commit the names.
- Adding roles means updating the `dispatch_roles` check constraint (start from the **live** definition), `ROLE_NAMES` in
  `common.js`, the nav, `index.html`, and the role list in `admin.html` and its functions.
- **Safety:** both new roles must be excluded from `dispatch_has_role()` with no argument, exactly like `projects`.
  Otherwise desk users could read shipments, customers and values.
- `stockcount.html` must not use `startPage()`, which loads trucking data. Follow `build.html`.
- Log desk actions through `_audit(...)` with entity `stock_count`.
- Apart from the role changes, the migration only adds things. It runs on the production database, so **get Joel's
  go-ahead before applying it**.

## 10. Offline

- An entry is written to IndexedDB **before** the screen says Saved. Then sync, retrying every 20 seconds and on reconnect.
- Always visible: **All sent** or **3 not sent yet**. Warn before leaving or changing event with unsent entries.
- Cache the app, item list and bay list. Request persistent storage. Search, counting, unknown items and photos all work offline.
- If a phone can't sync at all, **Show unsent** lists its entries so the desk can type them in.
- An app update must never clear unsent entries. Version the IndexedDB schema.

## 11. Build order

Each step ends working. If time runs short, stop at the cut line.

1. Migration, settlement function and its tests
2. Counter page: join, bays, search, Count 1, offline sync
3. Count 2, recounts, helping and carrying on
4. Desk: Board, Needs attention, Setup, bays, snapshot
5. Paper entry and printed sheets (needed first, Monday morning)
6. Unknown items with photos
7. Variance, Not found yet, Finish and exports

**— cut line: everything above is needed for Monday, except Finish, which is needed by Wednesday —**

8. Suggested bays, bay QR labels, photo thumbnails in search, pasted rows

## 12. Before go-live

Automated: the settlement table, idempotent sync, and a check that no counter function returns a book quantity, a cost, or
another count's quantity.

In a browser, with several tablet- and phone-sized windows:

- Two devices help on one bay and the piles add up.
- One goes offline, counts 5 items, reloads, reconnects: all 5 arrive once.
- Two offline devices start the same bay: the desk is asked.
- An unknown item counted in both rounds is matched to an item already in that bay: totals are right in each count.
- "Wrong item" accepted: the correct item settles without another count.
- A bay is renamed mid-count: nothing is lost.
- A paper site is entered, mismatched, recounted, closed and exported.

**Sunday rehearsal at 71** (a `rehearsal` event, kept separate from live data): 4 bays, 3 groups, the real picking tablets plus one phone, with a
person swap mid-bay, Wi-Fi switched off for one bay, one unknown item and one forced mismatch. Time it.

**Go** if no entry was lost, totals match a hand check, and counters needed no help after the first bay. **Otherwise use
paper** with the printed sheets and the Paper entry tab. Print blank sheets for every bay either way.

## 13. Still open

| Question | Assumed until answered |
|---|---|
| Does Acumatica treat missing items as 0? | Send zeros |
| Hill Run: one count or two? | Two |
| Open or part cases, and items stocked by the unit or dozen: how are they counted? | Full cases only; for items not stocked in cases, count in the unit Acumatica uses |
| Is damaged stock part of the uploaded count? | Yes, and reported separately |
| 2C transfer posted, Clarendon Park explained? | Closing warning stays on |
| Who works the desk besides the five override users? | Joel to name |

## Teams, approvals and issue reports (added 28 December 2026)

- Tablets sign in with the count code and a 4-digit **team PIN** made at the desk (lead, plus partner). Typed names
  remain as a fallback setting. A team on a second tablet signs the first out.
- The desk approves every exception: joining a bay another team is counting, and counting a bay a team member has
  counted before. Supervisor teams may help on a busy bay without approval and get a link to the desk (which still needs
  Microsoft sign-in), but they also need approval to start a second count of a bay they counted.
- A team can **reopen** the count it submitted for 15 minutes, with no approval, unless a later count has been entered or
  a comparison has already found a difference.
- Desk tabs: **Approvals** (someone is waiting), **Teams**, and **Issues** split into *Products*, *Counts* and *Not found yet*.
- **Issue Reporting** on the tablet: bay missing or mislabelled, can't reach stock, send a supervisor, other. Queued offline.
- "Wrong item" was removed: tap **Not here**, then add the item that is there.
- A team can be given a **warehouse** on the Teams tab. Its tablet lists only that warehouse's bays; supervisors and teams set to Any see all.
