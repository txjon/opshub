// A vendor charge paid by card, logged against a job (Dec 1 2026). ONE write
// for the billing page's "Confirm card charge" and the job page's "Ordered
// online" (vendors with ap_vendors.orders_online: Sticker Mule, ONE OFF), so
// the billing queue sees both the same way and closes the line.
type Db = any;
// the job page's online-order entry: one per job and vendor, changed in place
export const ONLINE_NOTE = "Ordered online (card at checkout)";
const $ = (n: number) => `$${(Number(n) || 0).toFixed(2)}`;

// The double-log guard (Dec 1 2026): an online order's card total is logged
// once, from the job page or from Billing, never both. Returns why not, or
// null. `online` = the caller is the job page's Ordered.
export async function cardChargeBlocked(db: Db, jobId: string, apVendorId: string, online: boolean): Promise<string | null> {
  const { data, error } = await db.from("cost_entries").select("amount, notes").eq("job_id", jobId).eq("vendor_id", apVendorId).eq("bill_method", "credit_card");
  if (error) return error.message;
  const rows = (data || []) as any[];
  if (online) {
    const other = rows.find(r => r.notes !== ONLINE_NOTE);
    return other ? `A card charge of ${$(other.amount)} is already logged for this on Billing. Change it there.` : null;
  }
  const mine = rows.find(r => r.notes === ONLINE_NOTE);
  return mine ? `This was ordered online and its card total (${$(mine.amount)}) is already logged from the job. Change it there.` : null;
}
export type CardCharge = {
  jobId: string; apVendorId: string; vendorName: string; amount: number;
  ref?: string | null; poRef?: string | null; expected?: number | null; note: string;
};

export async function logCardCharge(db: Db, c: CardCharge): Promise<{ error: string | null }> {
  const amount = Math.round((Number(c.amount) || 0) * 100) / 100;
  if (amount <= 0) return { error: "Enter the card total" };
  const blocked = await cardChargeBlocked(db, c.jobId, c.apVendorId, c.note === ONLINE_NOTE);
  if (blocked) return { error: blocked };
  const { error } = await db.from("cost_entries").insert({
    source: "decorator_invoice",
    vendor_id: c.apVendorId, vendor_name: c.vendorName,
    vendor_invoice_number: (c.ref || "").trim() || null,
    po_ref: c.poRef || null, job_id: c.jobId,
    amount, expected_amount: c.expected ?? null,
    // charge_type check constraint (mig 098): production/setup_mold/sample/freight/other
    charge_type: "production", status: "matched",
    bill_method: "credit_card",
    notes: c.note,
  });
  return { error: error ? error.message : null };
}
