// Supabase Edge Function: sync-stock-items
// Pulls IN-StockItem from Acumatica OData, replaces stock_items_raw with it,
// then appends a daily snapshot (KEY ITEMS ONLY) to stock_snapshots.
// The whole list is fetched before anything changes, so a failed or empty pull
// leaves the previous list in place.
// Schedule: pg_cron job sync-stock-items-nightly.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// ─── CONFIG ──────────────────────────────────────────────────────────────────
const ACUMATICA_BASE_URL  = "https://dflimporters.acumatica.com";
const ACUMATICA_USERNAME  = Deno.env.get("ACUMATICA_USERNAME")!;
const ACUMATICA_PASSWORD  = Deno.env.get("ACUMATICA_PASSWORD")!;

const SUPABASE_URL         = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const ODATA_ENDPOINT = `${ACUMATICA_BASE_URL}/odata/dfl%20importers/IN-StockItem`;
const BATCH_SIZE     = 500;
// ─────────────────────────────────────────────────────────────────────────────

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

function basicAuthHeader(): string {
  return `Basic ${btoa(`${ACUMATICA_USERNAME}:${ACUMATICA_PASSWORD}`)}`;
}

function t(val: any): string | null {
  return val != null ? String(val).trim() || null : null;
}

function num(val: any): number {
  if (val == null) return 0;
  const n = parseFloat(val);
  return isNaN(n) ? 0 : n;
}

async function fetchPage(skip: number): Promise<any[]> {
  const url = new URL(ODATA_ENDPOINT);
  url.searchParams.set("$top",    String(BATCH_SIZE));
  url.searchParams.set("$skip",   String(skip));
  url.searchParams.set("$format", "json");

  console.log(`Fetching stock items — skip=${skip}`);

  const res = await fetch(url.toString(), {
    headers: { Authorization: basicAuthHeader(), Accept: "application/json" },
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`OData fetch failed at skip=${skip}: ${res.status} — ${body}`);
  }

  const json = await res.json();
  return Array.isArray(json) ? json : (json.value ?? []);
}

function transformRawRow(row: any): Record<string, any> {
  return {
    inventory_id:  t(row.InventoryID),
    description:   t(row.Description),
    item_status:   t(row.ItemStatus),
    item_class:    t(row.ItemClass),
    warehouse:     t(row.Warehouse),
    on_hand:       num(row.OnHand),
    default_price: num(row.DefaultPrice),
    avg_cost:      num(row.AvgCost),
    key_item:      t(row.KeyItem),
    last_synced_at: new Date().toISOString(),
  };
}

async function runSync(): Promise<void> {
  console.log("Starting sync-stock-items...");

  // ── Step 1: Fetch everything from Acumatica ─────────────────────────────────
  let skip       = 0;
  let totalFetch = 0;
  const allRows: Record<string, any>[] = [];

  while (true) {
    const rows = await fetchPage(skip);
    if (rows.length === 0) break;

    const transformed = rows.map(transformRawRow).filter(r => r.inventory_id !== null);
    allRows.push(...transformed);
    totalFetch += rows.length;
    console.log(`Fetched ${totalFetch} rows so far...`);

    if (rows.length < BATCH_SIZE) break;
    skip += BATCH_SIZE;
  }

  // ── Step 2: Swap the new list in (refuses an empty or half-size list) ───────
  const { error: repErr } = await supabase.rpc("replace_stock_items_raw", { p_rows: allRows });
  if (repErr) throw new Error(`Replace failed: ${repErr.message}`);
  console.log(`stock_items_raw loaded with ${allRows.length} rows.`);

  // ── Step 3: Write today's snapshot (key items only, summed across warehouses)
  const today = new Date().toISOString().split('T')[0];

  const { error: snapErr } = await supabase.rpc("upsert_stock_snapshot", { p_date: today });
  if (snapErr) throw new Error(`Snapshot upsert failed: ${snapErr.message}`);

  console.log(`stock_snapshots updated for ${today}. Sync complete.`);
}

// ─── MAIN ────────────────────────────────────────────────────────────────────
Deno.serve(async (_req) => {
  EdgeRuntime.waitUntil(
    runSync().catch(err => console.error("sync-stock-items failed:", err))
  );

  return new Response(
    JSON.stringify({
      success: true,
      message: "sync-stock-items started. Check logs for progress."
    }),
    { headers: { "Content-Type": "application/json" } }
  );
});
