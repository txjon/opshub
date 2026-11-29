// WHAT THE CLIENT DID ON THEIR PLANNER (mig 223, Nov 29 2026). The hub
// routes log each client action here; api/cron/client-digest emails what
// isn't emailed yet. HPD clicks on the client's link are never logged
// (callers skip staff). A log failure never sinks the action it records.
type Db = any;

export type PlannerEventKind = "verdict" | "note" | "share" | "release_add" | "release_remove";
export type PlannerEvent = {
  sheet_id: string; item_id?: string | null; kind: PlannerEventKind;
  from_verdict?: string | null; to_verdict?: string | null;
  note?: string | null; release_id?: string | null;
  release_title?: string | null;   // kept: a deleted release nulls release_id
};

export async function logPlannerEvent(db: Db, e: PlannerEvent): Promise<void> {
  try { await db.from("planner_events").insert(e as never); } catch {}
}
