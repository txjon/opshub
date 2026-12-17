"use client";
// Who the business depends on and what each one has. Not client contacts:
// those live on the client.
import { useState } from "react";
import { T } from "@/lib/theme";
import { Btn, Note, Page, Tag, TapCard, TapStyles } from "../ui";
import { EditRecord, type Edit } from "../EditRecord";
import { useBusiness } from "../useBusiness";

const link = { color: T.blue, textDecoration: "none", fontWeight: 600 } as const;

export default function WhoToCallPage() {
  const biz = useBusiness();
  const [edit, setEdit] = useState<Edit | null>(null);
  const d = biz.data;
  return (
    <Page biz={biz} title="Who to Call" action={<Btn onClick={() => setEdit({ kind: "contact", row: null })}>+ Contact</Btn>}
      sub="The people the business depends on and what each one has. Client contacts stay on their client.">
      {d && (
        <>
          <TapStyles />
          {!d.contacts.length && <div style={{ color: T.faint, fontSize: 13 }}>Nobody here yet. Add the people you&apos;d call when something breaks.</div>}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 320px), 1fr))", gap: 10 }}>
            {d.contacts.map(c => {
              const about = d.obligations.filter(o => o.contact_id === c.id).map(o => o.vendor);
              return (
                <TapCard key={c.id} onClick={() => setEdit({ kind: "contact", row: c })}>
                  <div style={{ fontSize: 14, fontWeight: 800 }}>{c.name}</div>
                  <div style={{ fontSize: 11.5, color: T.faint, marginTop: 2 }}>{[c.role, c.org !== c.name && c.org].filter(Boolean).join(" · ")}</div>
                  {(c.email || c.phone) && (
                    <div style={{ fontSize: 12.5, marginTop: 8, display: "flex", flexWrap: "wrap", gap: "4px 14px" }} onClick={e => e.stopPropagation()}>
                      {c.email && <a href={`mailto:${c.email}`} style={link}>{c.email}</a>}
                      {c.phone && <a href={`tel:${c.phone.replace(/[^\d+]/g, "")}`} style={link}>{c.phone}</a>}
                    </div>
                  )}
                  {c.owns && <div style={{ marginTop: 10 }}><Tag>Has</Tag><div style={{ fontSize: 12.5, lineHeight: 1.5, marginTop: 2 }}>{c.owns}</div></div>}
                  {about.length > 0 && <div style={{ marginTop: 10 }}><Tag>Call about</Tag><div style={{ fontSize: 12.5, lineHeight: 1.5, marginTop: 2 }}>{about.join(" · ")}</div></div>}
                  {c.note && <Note>{c.note}</Note>}
                </TapCard>
              );
            })}
          </div>
        </>
      )}
      {edit && d && <EditRecord biz={biz} edit={edit} onClose={() => setEdit(null)} />}
    </Page>
  );
}
