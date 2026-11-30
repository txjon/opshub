import { redirect } from "next/navigation";
import { createClient as createAdmin } from "@supabase/supabase-js";
import { hubClientLookup, hasPlanner } from "@/lib/hub-client";

// The old Studio and Designs pages (Nov 29 2026): a Planner client lands on
// his Planner instead, so an old saved link still goes somewhere real.
export async function plannerInstead(token: string) {
  const db = createAdmin(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  const { data: client } = await hubClientLookup(db, token, "id, portal_features");
  if (client && (await hasPlanner(db, client.id, client.portal_features))) redirect(`/portal/client/${token}/line-sheet`);
}
