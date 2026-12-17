"use client";
// The Business, at a glance: what lands next, what breaks first, what nobody
// has picked up. Every number links to the page where it gets fixed.
import { useState } from "react";
import Link from "next/link";
import { T } from "@/lib/theme";
import { fmtDay, fmtDayYear, todayPacific } from "@/lib/dates";
import { inDays, money, overview, yearlyTotal, type Obligation } from "@/lib/business";
import { OwnerTag, Page, SectionHead, Table, TapCard, TapStyles, num, tap } from "./ui";
import { ownerCol, paysFromCol, vendorCol, yearlyCol } from "./obligationCols";
import { EditRecord, type Edit } from "./EditRecord";
import { useBusiness } from "./useBusiness";

export default function BusinessPage() {
  const biz = useBusiness();
  const [edit, setEdit] = useState<Edit | null>(null);
  const d = biz.data;
  const o = d && overview(d, todayPacific());
  const tile = (href: string, label: string, n: number, sub: string, color: string) => (
    <Link href={href} className="biz-tap" style={{ background: T.card, border: `1px solid ${T.border}`, borderRadius: 10, padding: "13px 16px", textDecoration: "none", color: T.text, minWidth: 0 }}>
      <div style={{ fontSize: 9.5, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", color: T.muted }}>{label}</div>
      <div style={{ ...num, fontSize: 26, fontWeight: 700, marginTop: 3, color }}>{n}</div>
      <div style={{ fontSize: 11.5, color: T.faint, marginTop: 2, lineHeight: 1.4 }}>{sub}</div>
    </Link>
  );
  return (
    <Page biz={biz} title="The Business" sub="What has to keep happening for the company to run, and who has each piece. Only you can see this section.">
      {d && o && (
        <>
          <TapStyles />
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(155px, 1fr))", gap: 8 }}>
            {tile("/business/obligations", "Recurring costs", d.obligations.length, `${money(o.total)} a year`, T.text)}
            {tile("/business/payment-methods", "On a card going away", o.stranded.length, o.dying.map(x => x.method.label).join(", ") || "Nothing stranded", o.stranded.length ? T.red : T.green)}
            {tile("/business/obligations?owner=Unassigned", "Without an owner", o.unowned.length, o.unowned.length ? "Needs a name" : "Every cost has one", o.unowned.length ? T.amber : T.green)}
            {tile("/business/runbook?show=gaps", "Runbook gaps", o.gaps.length, o.gaps.length ? "Steps not covered yet" : "Every step is covered", o.gaps.length ? T.amber : T.green)}
          </div>

          <SectionHead title="Next 14 days" sub="Monthly costs, by the day they usually land" />
          <Table<Obligation>
            rows={o.due.map(x => x.o)} onPick={row => setEdit({ kind: "obligation", row })}
            empty="No monthly costs land in the next 14 days."
            cols={[
              { head: "Lands", phone: "sub", cell: r => { const on = o.due.find(x => x.o.id === r.id)!.on; return <span style={num}>~{fmtDay(on)} <span style={{ color: T.faint }}>{inDays(on)}</span></span>; } },
              vendorCol, paysFromCol(d.methods), ownerCol, yearlyCol,
            ]}
          />

          {o.dying.length > 0 && <SectionHead title="What breaks first" sub="Each of these needs a new card on file" />}
          <div style={{ display: "grid", gap: 8 }}>
            {o.dying.map(({ method, bills }) => (
              <div key={method.id} style={{ background: T.card, border: `1px solid ${T.border}`, borderRadius: 10, padding: "14px 16px" }}>
                <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 14, fontWeight: 800 }}>{method.label}</span>
                  {method.closes_on && <span style={{ ...num, fontSize: 12, color: T.red }}>{method.status === "closed" ? "closed" : "closes"} {fmtDayYear(method.closes_on)} · {inDays(method.closes_on)}</span>}
                  <span style={{ ...num, fontSize: 12, color: T.muted, marginLeft: "auto" }}>{bills.length} {bills.length === 1 ? "cost" : "costs"} · {money(yearlyTotal(bills))} a year</span>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "2px 16px", marginTop: 8 }}>
                  {bills.map(b => (
                    <span key={b.id} {...tap(() => setEdit({ kind: "obligation", row: b }))} style={{ fontSize: 12.5, color: T.muted, padding: "5px 0", cursor: "pointer", borderBottom: "1px dotted currentColor" }}>{b.vendor}</span>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {o.gaps.length > 0 && <SectionHead title="Runbook gaps" sub="Steps marked as needing attention" />}
          <div style={{ display: "grid", gap: 8 }}>
            {o.gaps.map(t => (
              <TapCard key={t.id} onClick={() => setEdit({ kind: "task", row: t })}>
                <div style={{ display: "flex", alignItems: "baseline", gap: 12 }}>
                  <span style={{ fontSize: 13.5, fontWeight: 700, flex: 1, minWidth: 0 }}>{t.title}</span>
                  <OwnerTag owner={t.owner} />
                </div>
                {(t.why || t.detail) && <div style={{ fontSize: 12.5, color: T.muted, marginTop: 4, lineHeight: 1.5 }}>{t.why || t.detail}</div>}
              </TapCard>
            ))}
          </div>
        </>
      )}
      {edit && d && <EditRecord biz={biz} edit={edit} onClose={() => setEdit(null)} />}
    </Page>
  );
}
