"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import type { BusinessData } from "@/lib/business";

export type BusinessTable = "business_payment_methods" | "business_contacts" | "business_obligations" | "business_tasks";
export type Business = {
  data: BusinessData | null;
  err: string;
  /** id null = new row. Resolves to an error message, or null when saved. */
  save: (table: BusinessTable, id: string | null, values: Record<string, unknown>) => Promise<string | null>;
  remove: (table: BusinessTable, id: string) => Promise<string | null>;
};

// One load and one write path for every page in the section.
export function useBusiness(): Business {
  const db = useMemo(() => createClient(), []);
  const [data, setData] = useState<BusinessData | null>(null);
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    try {
      const [m, c, o, t] = await Promise.all([
        db.from("business_payment_methods").select("*"),
        db.from("business_contacts").select("*").order("sort").order("name"),
        db.from("business_obligations").select("*"),
        db.from("business_tasks").select("*"),
      ]);
      const bad = [m, c, o, t].find(r => r.error);
      if (bad?.error) { setErr(`Couldn't load The Business: ${bad.error.message}`); return; }
      setErr("");
      setData({ methods: m.data || [], contacts: c.data || [], obligations: o.data || [], tasks: t.data || [] });
    } catch (e: any) { setErr(`Couldn't load The Business: ${e?.message || "network error"}`); }
  }, [db]);
  useEffect(() => { load(); }, [load]);

  // .select() on both writes: a row the database refuses comes back empty,
  // with no error. That must read as a failure, never as saved.
  const save = useCallback<Business["save"]>(async (table, id, values) => {
    try {
      const t = db.from(table) as any;
      const { data: rows, error } = id
        ? await t.update({ ...values, updated_at: new Date().toISOString() }).eq("id", id).select("id")
        : await t.insert(values).select("id");
      if (error) return error.code === "23505" ? "There's already one with that name." : error.message;
      if (!rows?.length) return "Nothing was saved. Reload the page and try again.";
      await load();
      return null;
    } catch (e: any) { return e?.message || "Couldn't reach the server."; }
  }, [db, load]);

  const remove = useCallback<Business["remove"]>(async (table, id) => {
    try {
      const { data: rows, error } = await (db.from(table) as any).delete().eq("id", id).select("id");
      if (error) return error.message;
      if (!rows?.length) return "Nothing was deleted. Reload the page and try again.";
      await load();
      return null;
    } catch (e: any) { return e?.message || "Couldn't reach the server."; }
  }, [db, load]);

  return { data, err, save, remove };
}
