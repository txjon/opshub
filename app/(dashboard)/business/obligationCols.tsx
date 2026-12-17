"use client";
import { T } from "@/lib/theme";
import { money, type Obligation, type PaymentMethod } from "@/lib/business";
import { OwnerTag, num, type Col } from "./ui";

// The columns every obligation table shares, so the overview, the full list
// and a payment method's own list can't drift apart.
export const vendorCol: Col<Obligation> = { head: "Vendor", phone: "lead", cell: o => <span style={{ fontWeight: 700 }}>{o.vendor}</span> };
export const yearlyCol: Col<Obligation> = { head: "Yearly", phone: "side", right: true, cell: o => <span style={num}>{money(Number(o.annual_amount))}</span> };
export const ownerCol: Col<Obligation> = { head: "Owner", phone: "sub", cell: o => <OwnerTag owner={o.owner} /> };
export const paysFromCol = (methods: PaymentMethod[]): Col<Obligation> => ({
  head: "Pays from", phone: "sub",
  cell: o => {
    const m = methods.find(x => x.id === o.payment_method_id);
    if (!m) return <span style={{ color: T.amber }}>Not set</span>;
    return <span style={{ color: m.status === "active" ? T.muted : T.red }}>{m.label}</span>;
  },
});
