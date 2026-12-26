// sc-upload: photo upload from the stock count counter app (docs/stock-count-spec.md section 6).
// Counters have no accounts, so deploy with verify_jwt = false. One JPEG per call:
//   POST  x-sc-token (device token), x-sc-photo (uuid), x-sc-unknown (uuid); body = the image, at most 6 MB.
// The database checks the token and says where the file goes in the private sc-photos bucket.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const MAX = 6 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, x-sc-token, x-sc-photo, x-sc-unknown, apikey, authorization, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return json(405, { ok: false });
  const token = req.headers.get("x-sc-token") ?? "";
  const photo = req.headers.get("x-sc-photo") ?? "";
  const unknown = req.headers.get("x-sc-unknown") ?? "";
  if (!/^[0-9a-f]{64}$/i.test(token) || !UUID.test(photo) || !UUID.test(unknown)) return json(400, { ok: false, error: "Bad request" });
  if (Number(req.headers.get("content-length") ?? 0) > MAX) return json(413, { ok: false, error: "Image too large" });
  const body = new Uint8Array(await req.arrayBuffer());
  if (body.length < 4 || body.length > MAX || body[0] !== 0xff || body[1] !== 0xd8) return json(415, { ok: false, error: "JPEG only" });

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: path, error } = await sb.rpc("sc_file_authorize", { p_token: token, p_photo: photo, p_unknown: unknown });
  if (error || !path) return json(403, { ok: false, error: error?.message ?? "Not allowed" });
  const up = await sb.storage.from("sc-photos").upload(String(path), body, { contentType: "image/jpeg", upsert: true });
  if (up.error) return json(500, { ok: false, error: "Could not save the image" });
  const { error: mark } = await sb.from("sc_photos").update({ uploaded_at: new Date().toISOString() }).eq("id", photo);
  if (mark) return json(500, { ok: false, error: "Saved but not recorded" });
  return json(200, { ok: true });
});
