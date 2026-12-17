"use client";
// Every recurring cost: the day it lands, what it bills to, who has it.
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { T, font } from "@/lib/theme";
import { cadenceLabel, distinct, money, sortObligations, yearlyTotal, type Obligation } from "@/lib/business";
import { Btn, Filter, Page, Table, num } from "../ui";
import { ownerCol, paysFromCol, vendorCol, yearlyCol } from "../obligationCols";
import { EditRecord, type Edit } from "../EditRecord";
import { useBusiness } from "../useBusiness";

const link = { color: T.blue, fontWeight: 700, textDecoration: "none" } as const;

export default function ObligationsPage() {
  const biz = useBusiness();
  const params = useSearchParams();
  const [edit, setEdit] = useState<Edit | null>(null);
  const [q, setQ] = useState("");
  const [owner, setOwner] = useState(params.get("owner") || "");
  const [method, setMethod] = useState("");
  const d = biz.data;
  const needle = q.trim().toLowerCase();
  const rows = sortObligations((d?.obligations || []).filter(o =>
    (!owner || o.owner === owner) && (!method || (method === "none" ? !o.payment_method_id : o.payment_method_id === method))
    && (!needle || [o.vendor, o.account, o.note, o.owner].some(v => v?.toLowerCase().includes(needle)))));
  return (
    <Page biz={biz} title="Obligations" action={<Btn onClick={() => setEdit({ kind: "obligation", row: null })}>+ Obligation</Btn>}
      sub="Every recurring cost, by the day of the month it lands. Yearly figures are 2026 actuals from QuickBooks unless you've changed them.">
      {d && (
        <>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
            <Filter label="Owner" value={owner} onChange={setOwner} all="All owners" options={distinct([...d.obligations.map(o => o.owner), owner]).map(x => [x, x])} />
            <Filter label="Payment method" value={method} onChange={setMethod} all="All payment methods" options={[...d.methods.map((m): [string, string] => [m.id, m.label]), ["none", "Not set"]]} />
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search vendor, account, note…" aria-label="Search obligations"
              style={{ flex: "1 1 200px", minWidth: 0, background: T.surface, border: `1px solid ${T.border}`, borderRadius: 8, color: T.text, fontSize: 13, padding: "9px 12px", outline: "none", fontFamily: font }} />
          </div>
          <Table<Obligation>
            rows={rows} onPick={row => setEdit({ kind: "obligation", row })}
            empty={d.obligations.length ? "Nothing matches those filters." : "No recurring costs yet. Add one and it shows here by the day it lands."}
            cols={[
              { head: "Day", phone: "sub", cell: o => <span style={{ ...num, color: o.day_of_month ? T.text : T.faint }}>{o.day_of_month ?? "—"}</span> },
              vendorCol,
              { head: "How often", phone: "sub", cell: o => <span style={{ color: T.muted }}>{cadenceLabel(o.cadence)}</span> },
              { head: "Account", phone: "hide", cell: o => <span style={{ color: T.muted }}>{o.account}</span> },
              paysFromCol(d.methods), ownerCol, yearlyCol,
              { head: "Note", phone: "sub", wrap: true, cell: o => (
                <span style={{ color: T.faint, fontSize: 12, lineHeight: 1.45 }}>
                  {o.note}
                  {[["Pay", o.pay_url], ["Log in", o.login_url]].map(([l, href]) => href && (
                    <a key={l} href={href} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()} style={{ ...link, marginLeft: o.note ? 10 : 0, marginRight: 6 }}>{l}</a>
                  ))}
                </span>
              ) },
            ]}
          />
          <div style={{ ...num, fontSize: 11, color: T.faint, marginTop: 10 }}>{rows.length} of {d.obligations.length} · {money(yearlyTotal(rows))} a year</div>
        </>
      )}
      {edit && d && <EditRecord biz={biz} edit={edit} onClose={() => setEdit(null)} />}
    </Page>
  );
}
