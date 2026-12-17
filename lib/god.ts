import { createClient } from "@/lib/supabase/server";

// THE server-side check for The Business and the god modes: is_god only.
// Page grants never open these (lib/access GOD_ONLY), so every page and API
// route in the section asks here instead of re-reading profiles itself.
export async function godGate(): Promise<"ok" | "signed_out" | "denied"> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return "signed_out";
  const { data } = await supabase.from("profiles").select("is_god").eq("id", user.id).single();
  return data?.is_god === true ? "ok" : "denied";
}
