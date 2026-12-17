"use client";
// What gets done daily, weekly, monthly, quarterly and yearly, and by whom.
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { SegmentControl } from "@/components/board-kit";
import { T } from "@/lib/theme";
import { FREQUENCIES, distinct, sortTasks } from "@/lib/business";
import { Btn, Filter, OwnerTag, Page, SectionHead, Tag, TapCard, TapStyles } from "../ui";
import { EditRecord, type Edit } from "../EditRecord";
import { useBusiness } from "../useBusiness";

export default function RunbookPage() {
  const biz = useBusiness();
  const params = useSearchParams();
  const [edit, setEdit] = useState<Edit | null>(null);
  const [show, setShow] = useState<"all" | "gaps">(params.get("show") === "gaps" ? "gaps" : "all");
  const [owner, setOwner] = useState("");
  const d = biz.data;
  const rows = sortTasks((d?.tasks || []).filter(t => (show === "all" || t.at_risk) && (!owner || t.owner === owner)));
  return (
    <Page biz={biz} title="Runbook" action={<Btn onClick={() => setEdit({ kind: "task", row: null })}>+ Step</Btn>}
      sub="What gets done and how often, with who has it. Click a step to change it or hand it to someone.">
      {d && (
        <>
          <TapStyles />
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <SegmentControl options={[["all", `All ${d.tasks.length}`], ["gaps", `Gaps ${d.tasks.filter(t => t.at_risk).length}`]]} value={show} onChange={setShow} />
            <Filter label="Owner" value={owner} onChange={setOwner} all="All owners" options={distinct(d.tasks.map(t => t.owner)).map(x => [x, x])} />
          </div>
          {!rows.length && <div style={{ color: T.faint, fontSize: 13, padding: "24px 0" }}>{d.tasks.length ? "No steps match." : "No steps yet. Add one and it shows under how often it happens."}</div>}
          {FREQUENCIES.map(f => {
            const steps = rows.filter(t => t.frequency === f);
            return steps.length > 0 && (
              <section key={f}>
                <SectionHead title={f[0].toUpperCase() + f.slice(1)} />
                <div style={{ display: "grid", gap: 8 }}>
                  {steps.map(t => (
                    <TapCard key={t.id} onClick={() => setEdit({ kind: "task", row: t })}>
                      <div style={{ display: "flex", alignItems: "baseline", gap: "2px 12px", flexWrap: "wrap" }}>
                        <span style={{ fontSize: 13.5, fontWeight: 700, flex: "1 1 220px", minWidth: 0 }}>{t.title}</span>
                        {t.at_risk && <Tag color={T.amber}>Needs attention</Tag>}
                        <OwnerTag owner={t.owner} />
                      </div>
                      {t.detail && <div style={{ fontSize: 12.5, marginTop: 5, lineHeight: 1.5 }}>{t.detail}</div>}
                      {t.why && <div style={{ fontSize: 12.5, color: T.muted, marginTop: 4, lineHeight: 1.5 }}>{t.why}</div>}
                    </TapCard>
                  ))}
                </div>
              </section>
            );
          })}
        </>
      )}
      {edit && d && <EditRecord biz={biz} edit={edit} onClose={() => setEdit(null)} />}
    </Page>
  );
}
