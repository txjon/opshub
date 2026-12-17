"use client";
// What stops working if each card does. Click a cost to move it to another.
import { useState } from "react";
import { T, font } from "@/lib/theme";
import { fmtDayYear } from "@/lib/dates";
import { inDays, methodsWithLoad, money, yearlyTotal, type Obligation } from "@/lib/business";
import { Btn, Note, Page, Table, Tag, num } from "../ui";
import { ownerCol, vendorCol, yearlyCol } from "../obligationCols";
import { EditRecord, type Edit } from "../EditRecord";
import { useBusiness } from "../useBusiness";

export default function PaymentMethodsPage() {
  const biz = useBusiness();
  const [edit, setEdit] = useState<Edit | null>(null);
  const d = biz.data;
  const orphans = (d?.obligations || []).filter(o => !o.payment_method_id);
  const bills = (rows: Obligation[]) => (
    <Table<Obligation> rows={rows} onPick={row => setEdit({ kind: "obligation", row })} empty="Nothing recurring bills to this."
      cols={[{ head: "Day", phone: "sub", cell: o => <span style={{ ...num, color: o.day_of_month ? T.text : T.faint }}>{o.day_of_month ?? "—"}</span> }, vendorCol, ownerCol, yearlyCol]} />
  );
  return (
    <Page biz={biz} title="Payment Methods" action={<Btn onClick={() => setEdit({ kind: "method", row: null })}>+ Payment method</Btn>}
      sub="What stops working if each card does. Once a cost is moved at the vendor, click it here and change what it pays from.">
      {d && !d.methods.length && <div style={{ color: T.faint, fontSize: 13 }}>No payment methods yet. Add one, then point each recurring cost at it.</div>}
      <div style={{ display: "grid", gap: 26 }}>
        {d && orphans.length > 0 && (
          <section>
            <div style={{ fontSize: 15, fontWeight: 800, marginBottom: 10 }}>No payment method <Tag color={T.amber}>Needs one</Tag></div>
            {bills(orphans)}
          </section>
        )}
        {d && methodsWithLoad(d).map(({ method: m, bills: rows }) => {
          const going = m.status !== "active";
          const color = !going ? T.green : m.status === "closing" || rows.length ? T.red : T.faint;
          return (
            <section key={m.id} style={{ minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "baseline", gap: "4px 10px", flexWrap: "wrap" }}>
                <span style={{ fontSize: 15, fontWeight: 800 }}>{m.label}</span>
                <Tag color={color}>{m.status}</Tag>
                {m.closes_on && going && <span style={{ ...num, fontSize: 12, color }}>{fmtDayYear(m.closes_on)} · {inDays(m.closes_on)}</span>}
                <button type="button" onClick={() => setEdit({ kind: "method", row: m })} aria-label={`Edit ${m.label}`}
                  style={{ marginLeft: "auto", background: "none", border: "none", color: T.muted, fontSize: 12.5, fontWeight: 700, fontFamily: font, cursor: "pointer", padding: "8px 0 8px 12px" }}>Edit</button>
              </div>
              <div style={{ fontSize: 11.5, color: T.faint, marginBottom: 10 }}>
                {[m.kind, m.holder && `held by ${m.holder}`, rows.length && `${rows.length} recurring ${rows.length === 1 ? "cost" : "costs"}, ${money(yearlyTotal(rows))} a year`].filter(Boolean).join(" · ")}
                {m.note && <Note>{m.note}</Note>}
              </div>
              {(rows.length > 0 || !going) && bills(rows)}
            </section>
          );
        })}
      </div>
      {edit && d && <EditRecord biz={biz} edit={edit} onClose={() => setEdit(null)} />}
    </Page>
  );
}
