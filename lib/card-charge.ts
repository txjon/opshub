// A vendor charge paid by card, logged against a job (Dec 1 2026). ONE write
// for the billing page's "Confirm card charge" and the job page's "Ordered
// online" (vendors with ap_vendors.orders_online: Sticker Mule, ONE OFF), so
// the billing queue sees both the same way and closes the line.
type Db = any;
export type CardCharge = {
  jobId: string; apVendorId: string; vendorName: string; amount: number;
  ref?: string | null; poRef?: string | null; expected?: number | null; note: string;
};

export async function logCardCharge(db: Db, c: CardCharge): Promise<{ error: string | null }> {
  const amount = Math.round((Number(c.amount) || 0) * 100) / 100;
  if (amount <= 0) return { error: "Enter the card total" };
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
