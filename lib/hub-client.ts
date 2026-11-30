import { createClient as createServerClient } from "@/lib/supabase/server";
import { createClient as createAdmin } from "@supabase/supabase-js";

// The ONE way client-hub APIs resolve a client from a portal token.
//
// Rule: token + client_hub_enabled — a disabled hub is dark to the public
// (404s as "Invalid link" on every surface). EXCEPTION: a signed-in OpsHub
// user may open a dark hub — that's the pre-launch preview workflow (build
// the client's view, review it, THEN flip client_hub_enabled). The bypass
// rides the caller's own session cookie, so it works from the browser and
// never for a bare token link.
export async function hubClientLookup(db: any, token: string, cols: string): Promise<{ data: any }> {
  const { data } = await db.from("clients").select(cols)
    .eq("portal_token", token).eq("client_hub_enabled", true).maybeSingle();
  if (data) return { data };
  try {
    const sb = await createServerClient();
    const { data: { user } } = await sb.auth.getUser();
    if (user) {
      const { data: dark } = await db.from("clients").select(cols).eq("portal_token", token).maybeSingle();
      if (dark) return { data: dark };
    }
  } catch {}
  return { data: null };
}

// Client info page (hub /account): VIEW-ONLY by default (Jon, Oct 14 2026 —
// a forwarded hub link must never be able to change a ship-to or billing
// address). It opens for editing only while an info request staff emailed
// this client is fresh, or for a signed-in OpsHub user (preview).
export const INFO_REQUEST_DAYS = 30;
export const INFO_UPDATE_EMAIL = "hello@housepartydistro.com";
export async function infoFormEditable(db: any, clientId: string): Promise<boolean> {
  try {
    const sb = await createServerClient();
    const { data: { user } } = await sb.auth.getUser();
    if (user) return true;
  } catch {}
  const since = new Date(Date.now() - INFO_REQUEST_DAYS * 864e5).toISOString();
  const { data, error } = await db.from("mail_log").select("id").eq("kind", "client_info_request").eq("meta->>client_id", clientId).gte("created_at", since).limit(1);
  if (error) throw new Error(error.message);
  return !!data?.length;
}

// A PLANNER CLIENT (Nov 29 2026): a published, live line sheet and the
// 'releases' grant (the Planner's API rides it). His Planner is his one
// design door: the old Studio and Designs are closed to him, their pages send
// him to the Planner and their APIs refuse. His old designs stay saved.
export async function hasPlanner(db: any, clientId: string, features: string[] | null): Promise<boolean> {
  if (!(features || []).includes("releases")) return false;
  const { count } = await db.from("line_sheets").select("id", { count: "exact", head: true })
    .eq("client_id", clientId).gt("current_version", 0).is("archived_at", null);
  return (count || 0) > 0;
}

// The old Studio/Designs APIs' door check: a refusal for a Planner client, else null.
export async function oldStudioClosed(token: string): Promise<Response | null> {
  const db = createAdmin(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  const { data: client } = await hubClientLookup(db, token, "id, portal_features");
  if (!client || !(await hasPlanner(db, client.id, client.portal_features))) return null;
  return Response.json({ error: "Your designs live on your Planner now." }, { status: 410 });
}
