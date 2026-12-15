// Internal notification mail — ONE router (Jul 21 2026, Jon: "all emails
// need to land in the right place and be tailored for every combination").
//
// Every internal event goes through sendInternalMail(): the event picks its
// department inbox(es) and builds tailored copy from its payload. Adding a
// department = one env var; adding an event = one case here — call sites
// never hand-roll subjects or recipients again.
//
// Department addresses (env-overridable; everything falls back to
// production@ until the real inboxes exist):
//   EMAIL_LABS   — production / costing / studio   (default production@)
//   EMAIL_DISTRO — warehouse / receiving / pulls   (default production@)
//   EMAIL_ECOMM  — webstore / launches             (default production@)
import { Resend } from "resend";

const FALLBACK = "production@housepartydistro.com";
// Release emails (Final + changes after it) go to jon@ only while the flow is
// being proven (Jon, Dec 5 2026); EMAIL_RELEASES sets the real list later.
const RELEASE_TO = (process.env.EMAIL_RELEASES || "jon@housepartydistro.com").split(",").map(x => x.trim()).filter(Boolean);
export const DEPT = {
  labs: process.env.EMAIL_LABS || FALLBACK,
  // production — costing / quoting / ordering (Drake). The hub reorder rode
  // `labs`, which is creative@ in prod, so nobody who quotes saw it (FOG
  // HPD-2612-028, Dec 14 2026). Client approvals/payments already land here.
  production: process.env.EMAIL_PRODUCTION || FALLBACK,
  distro: process.env.EMAIL_DISTRO || FALLBACK,
  ecomm: process.env.EMAIL_ECOMM || FALLBACK,
  // billing — client company info / tax certificates (Jon, Oct 13)
  billing: process.env.EMAIL_BILLING || "billing@housepartydistro.com",
};

export type InternalEvent =
  | { kind: "cart_reorder"; client: string; jobNumber: string; title: string; itemCount: number; note?: string | null; jobId: string }
  | { kind: "pull_request"; client: string; itemName: string; jobNumber?: string | null; units: number; breakdown: string; reason: string }
  | { kind: "new_idea"; client: string; title: string; notes?: string | null; ready?: boolean }
  | { kind: "client_approved"; client: string; jobNumber: string; jobId: string }
  | { kind: "client_changes"; client: string; jobNumber: string; jobId: string; note?: string | null }
  // A client updated their company info / contacts / addresses / resale
  // certificates from their hub (lib/client-info).
  | { kind: "client_info_updated"; client: string; clientId: string; signer: string; applied: string[]; certsPending: number }
  // A client payment landed (QB webhook / manual sync — lib/payment-notify).
  // `stage` is where the job stood, so the DO THIS fits what's actually next.
  | { kind: "client_paid"; client: string; jobNumber: string; jobId: string; invoiceNumber: string | null;
      amount: number; paidTotal: number; invoiceTotal: number;
      items: { name: string; units: number }[];
      stage: "needs_pos" | "in_motion" | "complete" }
  | { kind: "release_final"; client: string; title: string; opens: string | null; closes: string | null; link: string; lines: { name: string; sizes: string[] | null; retail: number | null }[] }
  | { kind: "release_changes"; releases: { client: string; title: string; link: string; changes: { name: string | null; what: string; actor: "client" | "hpd" }[] }[] }
  | { kind: "idea_greenlit"; client: string; title: string; door: "order" | "later"; productCount: number; jobId?: string | null; jobNumber?: string | null }
  | { kind: "product_run"; client: string; title: string; units: number; jobId: string; jobNumber: string }
  | { kind: "lab_order_request"; client: string; title: string; blank?: string | null; qty?: number | null; note?: string | null }
  // THE DESIGNER DOOR (mig 165): the outside designer moved on a work order.
  | { kind: "designer_delivery" | "designer_reply"; title: string; woType: string; briefId: string; woId: string; jobId?: string | null; designer: string; note?: string | null };

// Exported for previews/tests only — sending goes through sendInternalMail.
export function build(e: InternalEvent): { to: string[]; subject: string; text: string } {
  // Directive voice (Jon: "here's what's coming is nice — here's what to do
  // with it is better"): every email = what happened, DO THIS (numbered,
  // with the exact link), DONE WHEN (the completion condition).
  const APP = "https://app.housepartydistro.com";
  switch (e.kind) {
    case "designer_delivery":
    case "designer_reply": {
      const delivered = e.kind === "designer_delivery";
      return {
        to: [DEPT.labs],
        subject: delivered ? `Designer delivered — "${e.title}" (${e.woType}) — review it` : `Designer replied — "${e.title}" (${e.woType})`,
        text: `${e.designer} ${delivered ? "delivered a file on" : "replied on"} the work order for "${e.title}".${e.note ? `\nTheir note: "${e.note}"` : ""}

DO THIS:
1. Open it: ${e.jobId ? `${APP}/jobs/${e.jobId}?wo=${e.woId}` : `${APP}/studio?brief=${e.briefId}&wo=${e.woId}`}
2. ${delivered ? "Look at the delivery. Accept it as the file, or reply with what to change" : "Answer them in the thread — they're waiting on you"}

DONE WHEN: ${delivered ? "the delivery is accepted or a revision is asked for" : "you've replied"}. Nothing else pings for this — it's on the desk until you act.`,
      };
    }
    case "cart_reorder":
      return {
        to: [DEPT.production],
        subject: `Client reorder — ${e.jobNumber} (${e.client}) — cost & quote it`,
        text: `${e.client} built a reorder in their hub: ${e.itemCount} item${e.itemCount === 1 ? "" : "s"}, sizes prefilled from their last run.${e.note ? `\nTheir note: "${e.note}"` : ""}

DO THIS:
1. Open the job: ${APP}/jobs/${e.jobId} (it's in Intake, tagged CLIENT)
2. Check blanks + pricing in Costing — their art carried over, artwork is already approved
3. Send the quote — approval opens in their hub automatically

DONE WHEN: the quote is sent. The client is actively waiting on this one.`,
      };
    case "pull_request":
      return {
        to: [DEPT.distro],
        subject: `Pull — ${e.units} pcs of ${e.itemName} (${e.client})`,
        text: `${e.client} requested a pull from their hub.

Item: ${e.itemName}${e.jobNumber ? ` (${e.jobNumber})` : ""}
Pull: ${e.breakdown}
${e.reason}

DO THIS:
1. Open the receiving board: ${APP}/receiving2 — the pull is pending against this item
2. Goods on hand? Pull it now. Still inbound? It's queued against the landing — pull at receive
3. Log the pulled quantities to mark it fulfilled

DONE WHEN: fulfilled quantities are logged. The client sees "requested" until then.`,
      };
    case "new_idea":
      if (e.ready) return {
        to: [DEPT.labs],
        subject: `READY TO MAKE — "${e.title}" (${e.client}) — not a sketch`,
        text: `${e.client} shared a product they say is ready to make: "${e.title}".${e.notes ? `\n${e.notes}` : ""}

DO THIS:
1. Open the Studio: ${APP}/studio2 — it's in "Your move"
2. Check the art actually IS final (print-ready or close); if it is, greenlight the path: build-out, quote, go
3. If it's not final, say so in the thread with exactly what's missing

DONE WHEN: it's moving toward a quote or they know what's needed. They think this is done — treat it with that urgency.`,
      };
      return {
        to: [DEPT.labs],
        subject: `New idea — "${e.title}" (${e.client}) — answer it`,
        text: `${e.client} dropped an idea in their Studio.

"${e.title}"${e.notes ? `\n${e.notes}` : ""}

DO THIS:
1. Open the Studio: ${APP}/studio2 — it's sitting in "Your move"
2. Read the idea + their build-out lines (formats, retails, notes per item)
3. Reply in the thread (Client-visible) — even a quick "love it, sketching soon" keeps the ping-pong alive. Send to a designer when it's ready to sketch

DONE WHEN: you've answered or it's with a designer. Silence is the only wrong move.`,
      };
    case "client_approved":
      return {
        to: [DEPT.labs],
        subject: `APPROVED — ${e.jobNumber} (${e.client}) — next gate is yours`,
        text: `${e.client} approved the full package (quote + proofs) in their hub. The phase has already advanced on its own.

DO THIS:
1. Open the job: ${APP}/jobs/${e.jobId}
2. Run the next gate: order blanks + send POs (Purchasing & Production on the job page)
3. If the invoice hasn't gone out, send it from Approvals & Billing on the job page

DONE WHEN: blanks are ordered and POs are out. This is a green light — treat it same-day.`,
      };
    case "client_paid": {
      const $ = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      const balance = Math.max(0, Math.round((e.invoiceTotal - e.paidTotal) * 100) / 100);
      const paidInFull = e.invoiceTotal > 0 && balance < 0.01;
      const inv = e.invoiceNumber ? `Invoice #${e.invoiceNumber}` : "Invoice";
      const units = e.items.reduce((a, i) => a + i.units, 0);
      const itemLines = e.items.map(i => `  - ${i.name}${i.units ? ` (${i.units.toLocaleString()} pcs)` : ""}`).join("\n");
      const money = paidInFull
        ? `${inv}: ${$(e.amount)} received. PAID IN FULL (${$(e.paidTotal)}).`
        : e.invoiceTotal > 0
        ? `${inv}: ${$(e.amount)} received. ${$(e.paidTotal)} of ${$(e.invoiceTotal)} paid, ${$(balance)} still open.`
        : `${inv}: ${$(e.amount)} received.`;
      const next = e.stage === "needs_pos"
        ? `DO THIS:
1. Open the job: ${APP}/jobs/${e.jobId}
2. Purchasing & Production: order the blanks and send the POs
3. Check the proofs are approved; chase any that aren't before the POs go

DONE WHEN: blanks are ordered and every PO is out. Money is in, so this is same-day.`
        : e.stage === "in_motion"
        ? `Production is already moving (POs are out), so nothing new is unlocked.

DO THIS:
1. Open the job: ${APP}/jobs/${e.jobId}
2. If anything was held for this payment (a ship, a release, a pickup), release it now${paidInFull ? "" : `
3. ${$(balance)} is still open: confirm the balance is on the client's radar`}

DONE WHEN: nothing on the job is waiting on money.`
        : `The job is already complete${paidInFull ? ", and this closes it out" : ""}.

DO THIS:
1. Open the job: ${APP}/jobs/${e.jobId}${paidInFull ? "\n2. Nothing else: it's settled" : `
2. ${$(balance)} is still open: confirm the balance is on the client's radar`}

DONE WHEN: ${paidInFull ? "nothing to do. This one is for the record." : "the invoice reads paid in full."}`;
      return {
        to: [DEPT.labs],
        subject: e.stage === "needs_pos"
          ? `PAID — ${e.jobNumber} (${e.client}) — order blanks + send POs`
          : `PAID — ${e.jobNumber} (${e.client})${paidInFull ? " — paid in full" : ` — ${$(balance)} open`}`,
        text: `${e.client} paid. ${money}

${e.items.length} item${e.items.length === 1 ? "" : "s"}${units ? `, ${units.toLocaleString()} pcs` : ""}:
${itemLines}

${next}`,
      };
    }
    case "client_info_updated":
      return {
        to: [DEPT.billing],
        subject: e.certsPending
          ? `TAX CERT TO REVIEW — ${e.client} updated their info`
          : `${e.client} updated their company info`,
        text: `${e.client} updated their company info in their hub${e.signer ? ` (signed by ${e.signer})` : ""}.

WHAT CHANGED (already applied):
${e.applied.length ? e.applied.map(a => `  - ${a}`).join("\n") : "  - nothing changed, they confirmed everything is current"}

${e.certsPending ? `DO THIS:
1. Open the client: ${APP}/clients/${e.clientId}
2. Tax certificates: open each certificate, check the state, permit number and name
3. Approve it (QuickBooks stops charging them tax) or reject it with a reason

DONE WHEN: every certificate is approved or rejected. Until then they're still taxed.` : `Nothing to do. This is for the record.`}`,
      };
    case "client_changes":
      return {
        to: [DEPT.labs],
        subject: `Changes requested — ${e.jobNumber} (${e.client})`,
        text: `${e.client} requested changes in their hub.
Their note: ${e.note || "(none — check the thread)"}

DO THIS:
1. Open the job: ${APP}/jobs/${e.jobId}?tab=quote (the change request shows at the top)
2. Revise the flagged proofs (tagged items flipped back to revision automatically)
3. Re-send — their approval re-opens in the hub on its own

DONE WHEN: revised proofs are back in front of them. Their clock is running on us now.`,
      };
    case "lab_order_request":
      return {
        to: [DEPT.labs],
        subject: `Lab order request — "${e.title}" (${e.client})${e.blank || e.qty ? ` — ${e.blank || "blank TBD"}${e.qty ? ` × ${e.qty}` : ""}` : ""}`,
        text: `${e.client} thumbed up "${e.title}" in the Lab and asked to order it.

Blank: ${e.blank || "not given"}
Qty: ${e.qty ?? "not given"}${e.note ? `\nTheir note: "${e.note}"` : ""}

DO THIS:
1. Open the studio: ${APP}/lab — it's on the Order requests rail
2. Price it against their blank + qty and get a quote back to them
3. Mark the request done on the rail once it's priced

DONE WHEN: they have a price. The request is an ask, not a commitment — the quote is where they say yes.`,
      };
    case "idea_greenlit": {
      const ordered = e.door === "order";
      return {
        to: [DEPT.labs],
        subject: ordered
          ? `GREENLIT + ORDERED — "${e.title}" (${e.client}) — ${e.jobNumber || "new job"}`
          : `Greenlit — "${e.title}" (${e.client}) — on the shelf`,
        text: ordered
          ? `${e.client} greenlit "${e.title}" and ordered it on the spot. ${e.productCount} product${e.productCount === 1 ? "" : "s"} born; the job is in Intake with their quantities.

DO THIS:
1. Open the job: ${APP}/jobs/${e.jobId}
2. Finish the build: blanks, style/color, decoration — the art is already approved
3. Cost it and send the quote — approval opens in their hub

DONE WHEN: the quote is sent. They committed with quantities — treat it same-day.`
          : `${e.client} greenlit "${e.title}" — ${e.productCount} product${e.productCount === 1 ? "" : "s"} now on their shelf, no order yet.

DO THIS:
Nothing urgent. It's in their catalog (ours mirrors it) — it comes back as an order, a drop slot, or a flip whenever they're ready.

DONE WHEN: it already is.`,
      };
    }
    case "product_run":
      return {
        to: [DEPT.labs],
        subject: `ORDERED from the shelf — "${e.title}" (${e.client}) — ${e.jobNumber}`,
        text: `${e.client} ordered "${e.title}" from their catalog: ${e.units.toLocaleString()} units. First run of this product — the job is in Intake with their sizes, art already approved.

DO THIS:
1. Open the job: ${APP}/jobs/${e.jobId}
2. Finish the build: blanks, style/color, decoration
3. Cost it and send the quote — approval opens in their hub

DONE WHEN: the quote is sent. They committed with quantities — treat it same-day.`,
      };
    // A release marked Final (Dec 5 2026): the starting gun for the store
    // build. Its changes after this come as release_changes (batched by
    // api/cron/release-changes); Got it on the Planner clears them.
    case "release_final": {
      const when = [e.opens ? `opens ${e.opens}` : "no open date", e.closes ? `closes ${e.closes}` : ""].filter(Boolean).join(", ");
      const noSizes = e.lines.filter(l => !(l.sizes || []).length).length;
      return {
        to: RELEASE_TO,
        subject: `${e.client} marked "${e.title}" Final: set up the store`,
        text: `${e.client} marked "${e.title}" Final (${when}). Set up the store from this lineup:

${e.lines.map(l => `- ${l.name}: ${(l.sizes || []).length ? (l.sizes || []).join(" ") : "NO SIZES YET"}${l.retail != null ? ` · $${l.retail}` : ""}`).join("\n")}
${noSizes ? `\n${noSizes} line${noSizes === 1 ? " has" : "s have"} no sizes yet. Get them before the listings go up.\n` : ""}
Changes are still allowed until it goes live. Each one comes in a change email and shows on the Planner until you tap "Got it, store matches".

${e.link}`,
      };
    }
    case "release_changes": {
      const n = e.releases.reduce((a, r) => a + r.changes.length, 0);
      return {
        to: RELEASE_TO,
        subject: e.releases.length === 1 ? `"${e.releases[0].title}" changed after Final (${e.releases[0].client})` : `${e.releases.length} Final releases changed`,
        text: `${n} change${n === 1 ? "" : "s"} to ${e.releases.length === 1 ? "a release" : "releases"} already marked Final. Update the store, then tap "Got it, store matches" on the Planner.

${e.releases.map(r => `${r.client} · ${r.title}
${r.changes.map(c => `- ${c.name || "The release"}: ${c.what}${c.actor === "hpd" ? " (HPD)" : ""}`).join("\n")}
${r.link}`).join("\n\n")}`,
      };
    }
  }
}

// true = the mail went (Resend accepted it)
export async function sendInternalMail(e: InternalEvent): Promise<boolean> {
  try {
    const { to, subject, text } = build(e);
    const resend = new Resend(process.env.RESEND_API_KEY!);
    // Resend reports a refused send in its result, it doesn't throw: without
    // this check a failed email was logged as sent
    const { error } = await resend.emails.send({ from: "OpsHub <production@housepartydistro.com>", to, subject, text });
    if (error) { console.error("[internal-mail] not sent:", e.kind, error.message || error); return false; }
    // append-only audit (mail_log, mig 144) — nothing in phase/date/wire
    // logic reads this table; a log failure never sinks the send either
    try {
      const { createClient } = await import("@supabase/supabase-js");
      const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
      await db.from("mail_log").insert({
        kind: e.kind,
        to_addrs: to,
        subject,
        job_id: (e as any).jobId || null,
        meta: { client: (e as any).client || null, title: (e as any).title || null },
      });
    } catch {}
    return true;
  } catch {
    // notification failure must never sink the action it announces
    return false;
  }
}
