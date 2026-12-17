"use client";
// Add or edit anything in The Business. One form driven by a field list per
// kind of record, so all four save, validate and delete the same way.
import { useState, type CSSProperties } from "react";
import { ModalShell } from "@/components/board-kit";
import { useConfirm } from "@/components/useConfirm";
import { T, font, mono } from "@/lib/theme";
import { useIsMobile } from "@/lib/useIsMobile";
import { CADENCES, FREQUENCIES, METHOD_STATUSES, UNASSIGNED, distinct, webUrl, type BusinessData, type Contact, type Obligation, type PaymentMethod, type Task } from "@/lib/business";
import { Btn } from "./ui";
import type { Business, BusinessTable } from "./useBusiness";

export type Edit =
  | { kind: "obligation"; row: Obligation | null }
  | { kind: "method"; row: PaymentMethod | null }
  | { kind: "task"; row: Task | null }
  | { kind: "contact"; row: Contact | null };

type Field = {
  key: string; label: string; half?: boolean; required?: boolean; hint?: string; blank?: string;
  type: "text" | "long" | "money" | "int" | "date" | "url" | "select" | "suggest" | "check";
  options?: [string, string][]; min?: number; max?: number;
};
type Spec = { table: BusinessTable; noun: string; fields: Field[]; name: (r: any) => string; onDelete: (r: any) => string };

const same = (xs: string[]): [string, string][] => xs.map(x => [x, x]);

function specFor(kind: Edit["kind"], d: BusinessData): Spec {
  const owners = same(distinct([...d.obligations.map(o => o.owner), ...d.tasks.map(t => t.owner), UNASSIGNED]));
  const owner: Field = { key: "owner", label: "Owner", type: "suggest", options: owners, half: true, blank: UNASSIGNED };
  switch (kind) {
    case "obligation": return {
      table: "business_obligations", noun: "obligation", name: r => r.vendor,
      onDelete: () => "It comes off every list here. Nothing changes in QuickBooks.",
      fields: [
        { key: "vendor", label: "Vendor", type: "text", required: true },
        { key: "payment_method_id", label: "Pays from", type: "select", options: [["", "Not set"], ...d.methods.map((m): [string, string] => [m.id, m.status === "active" ? m.label : `${m.label} (${m.status})`])], half: true },
        owner,
        { key: "cadence", label: "How often", type: "select", options: CADENCES, half: true },
        { key: "day_of_month", label: "Day of month", type: "int", min: 1, max: 31, half: true },
        { key: "annual_amount", label: "Yearly cost", type: "money", half: true },
        { key: "account", label: "Account", type: "suggest", options: same(distinct(d.obligations.map(o => o.account))), half: true },
        { key: "pay_url", label: "Pay link", type: "url", half: true },
        { key: "login_url", label: "Login link", type: "url", half: true },
        { key: "contact_id", label: "Who to call", type: "select", options: [["", "Nobody yet"], ...d.contacts.map((c): [string, string] => [c.id, c.name])] },
        { key: "note", label: "Note", type: "long" },
      ],
    };
    case "method": return {
      table: "business_payment_methods", noun: "payment method", name: r => r.label,
      onDelete: r => {
        const n = d.obligations.filter(o => o.payment_method_id === r.id).length;
        return n ? `${n} recurring ${n === 1 ? "cost bills" : "costs bill"} to it and will show no payment method.` : "Nothing recurring bills to it.";
      },
      fields: [
        { key: "label", label: "Name", type: "text", required: true, hint: "A name only. Never a card or account number." },
        { key: "kind", label: "Type", type: "suggest", options: same(distinct(["credit card", "bank account", "bill", ...d.methods.map(m => m.kind)])), half: true, blank: "credit card" },
        { key: "holder", label: "Held by", type: "text", half: true },
        { key: "status", label: "Status", type: "select", options: METHOD_STATUSES, half: true },
        { key: "closes_on", label: "Closes or closed on", type: "date", half: true },
        { key: "note", label: "Note", type: "long" },
      ],
    };
    case "task": return {
      table: "business_tasks", noun: "runbook step", name: r => r.title,
      onDelete: () => "It comes off the runbook.",
      fields: [
        { key: "title", label: "Step", type: "text", required: true },
        { key: "frequency", label: "How often", type: "select", options: FREQUENCIES.map((f): [string, string] => [f, f[0].toUpperCase() + f.slice(1)]), half: true },
        owner,
        { key: "detail", label: "How it's done", type: "long" },
        { key: "why", label: "Why it matters", type: "long" },
        { key: "sort", label: "Order in its list", type: "int", min: 0, max: 999, half: true },
        { key: "at_risk", label: "Needs attention", type: "check", half: true, hint: "Not covered yet" },
      ],
    };
    case "contact": return {
      table: "business_contacts", noun: "contact", name: r => r.name,
      onDelete: r => {
        const n = d.obligations.filter(o => o.contact_id === r.id).length;
        return n ? `${n} ${n === 1 ? "obligation lists" : "obligations list"} them as who to call.` : "They come off this list only, not a client's contacts.";
      },
      fields: [
        { key: "name", label: "Name", type: "text", required: true },
        { key: "org", label: "Company", type: "text", half: true },
        { key: "role", label: "Role", type: "text", half: true },
        { key: "email", label: "Email", type: "text", half: true },
        { key: "phone", label: "Phone", type: "text", half: true },
        { key: "owns", label: "What they own", type: "long" },
        { key: "note", label: "Note", type: "long" },
      ],
    };
  }
}

const DEFAULTS: Record<Edit["kind"], Record<string, unknown>> = {
  obligation: { cadence: "monthly", owner: UNASSIGNED },
  method: { kind: "credit card", status: "active" },
  task: { frequency: "weekly", owner: UNASSIGNED },
  contact: {},
};

type Form = Record<string, string | boolean>;
const toForm = (fields: Field[], row: Record<string, unknown>): Form =>
  Object.fromEntries(fields.map(f => [f.key, f.type === "check" ? row[f.key] === true : row[f.key] == null ? "" : String(row[f.key])]));

/** The form as column values, or the first thing wrong with it. */
function parse(fields: Field[], form: Form): { values?: Record<string, unknown>; error?: string } {
  const values: Record<string, unknown> = {};
  for (const f of fields) {
    const raw = form[f.key];
    if (typeof raw === "boolean") { values[f.key] = raw; continue; }
    const s = raw.trim();
    if (!s) {
      if (f.required) return { error: `${f.label} is needed.` };
      values[f.key] = f.type === "money" || f.key === "sort" ? 0 : f.blank ?? null;
      continue;
    }
    if (f.type === "money") {
      const n = Number(s.replace(/[$,\s]/g, ""));
      if (!Number.isFinite(n)) return { error: `${f.label} isn't a number.` };
      values[f.key] = Math.round(n * 100) / 100;
    } else if (f.type === "int") {
      const n = Number(s);
      if (!Number.isInteger(n) || n < f.min! || n > f.max!) return { error: `${f.label} is a whole number from ${f.min} to ${f.max}.` };
      values[f.key] = n;
    } else if (f.type === "url") {
      const u = webUrl(s);
      if (!u) return { error: `${f.label} isn't a web address.` };
      values[f.key] = u;
    } else values[f.key] = s;
  }
  return { values };
}

export function EditRecord({ biz, edit, onClose }: { biz: Business; edit: Edit; onClose: () => void }) {
  const isMobile = useIsMobile();
  const [confirm, confirmEl] = useConfirm();
  const spec = specFor(edit.kind, biz.data!);
  const [start] = useState(() => toForm(spec.fields, edit.row || DEFAULTS[edit.kind]));
  const [form, setForm] = useState(start);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const dirty = spec.fields.some(f => form[f.key] !== start[f.key]);
  const set = (k: string, v: string | boolean) => { setErr(""); setForm(p => ({ ...p, [k]: v })); };

  async function save() {
    const { values, error } = parse(spec.fields, form);
    if (error || !values) { setErr(error || "Check the form."); return; }
    // a new step with no order goes last in its list
    if (edit.kind === "task" && !edit.row && !String(form.sort).trim())
      values.sort = Math.max(0, ...biz.data!.tasks.filter(t => t.frequency === values.frequency).map(t => t.sort)) + 1;
    setBusy(true);
    const failed = await biz.save(spec.table, edit.row?.id ?? null, values);
    setBusy(false);
    if (failed) setErr(`Not saved: ${failed}`); else onClose();
  }
  async function del() {
    if (!edit.row || !await confirm({ title: `Delete ${spec.name(edit.row)}?`, message: spec.onDelete(edit.row), confirmLabel: `Delete ${spec.noun}` })) return;
    setBusy(true);
    const failed = await biz.remove(spec.table, edit.row.id);
    setBusy(false);
    if (failed) setErr(`Not deleted: ${failed}`); else onClose();
  }

  // 16px on phones: anything smaller and iOS zooms the page on focus
  const box: CSSProperties = { width: "100%", boxSizing: "border-box", background: T.surface, color: T.text, border: `1px solid ${T.border}`, borderRadius: 8, padding: "9px 12px", minHeight: isMobile ? 44 : 38, fontSize: isMobile ? 16 : 13, fontFamily: font, outline: "none", colorScheme: "dark" };
  const input = (f: Field) => {
    const id = `biz-${f.key}`;
    const v = form[f.key];
    if (typeof v === "boolean") return (
      <label style={{ ...box, display: "flex", alignItems: "center", gap: 10, cursor: "pointer" }}>
        <input id={id} type="checkbox" checked={v} onChange={e => set(f.key, e.target.checked)} style={{ width: 16, height: 16, accentColor: T.amber }} />
        <span style={{ color: T.muted, fontSize: 13 }}>{f.hint}</span>
      </label>
    );
    const p = { id, value: v, onChange: (e: { target: { value: string } }) => set(f.key, e.target.value) };
    if (f.type === "long") return <textarea {...p} rows={3} style={{ ...box, resize: "vertical", lineHeight: 1.5 }} />;
    if (f.type === "select") return <select {...p} style={box}>{f.options!.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>;
    if (f.type === "suggest") return <><input {...p} list={`${id}-list`} autoComplete="off" style={box} /><datalist id={`${id}-list`}>{f.options!.map(([k]) => <option key={k} value={k} />)}</datalist></>;
    const numeric = f.type === "money" || f.type === "int";
    return <input {...p} type={f.type === "date" ? "date" : "text"} inputMode={f.type === "money" ? "decimal" : f.type === "int" ? "numeric" : f.type === "url" ? "url" : undefined}
      autoComplete="off" style={{ ...box, fontFamily: numeric || f.type === "date" ? mono : font }} />;
  };

  return (
    <ModalShell onClose={onClose} maxWidth={560} dismissable={!dirty && !busy}>
      {confirmEl}
      <form onSubmit={e => { e.preventDefault(); if (!busy) save(); }} style={{ color: T.text }}>
        <div style={{ padding: "18px 22px 14px", borderBottom: `1px solid ${T.border}` }}>
          <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", color: T.faint }}>{edit.row ? "Edit" : "New"} {spec.noun}</div>
          <div style={{ fontSize: 17, fontWeight: 700, marginTop: 3 }}>{edit.row ? spec.name(edit.row) : `Add ${/^[aeiou]/.test(spec.noun) ? "an" : "a"} ${spec.noun}`}</div>
        </div>
        <div style={{ padding: "16px 22px", display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 14 }}>
          {spec.fields.map(f => (
            <div key={f.key} style={{ gridColumn: f.half && !isMobile ? undefined : "1 / -1", minWidth: 0 }}>
              <label htmlFor={`biz-${f.key}`} style={{ display: "block", fontSize: 10, fontWeight: 800, letterSpacing: "0.06em", textTransform: "uppercase", color: T.muted, marginBottom: 5 }}>{f.label}</label>
              {input(f)}
              {f.hint && f.type !== "check" && <div style={{ fontSize: 11, color: T.faint, marginTop: 4 }}>{f.hint}</div>}
            </div>
          ))}
        </div>
        {err && <div role="alert" style={{ padding: "0 22px 12px", color: T.red, fontSize: 12.5, fontWeight: 700 }}>{err}</div>}
        <div style={{ padding: "14px 22px", borderTop: `1px solid ${T.border}`, display: "flex", gap: 8, justifyContent: "flex-end" }}>
          {edit.row && <div style={{ marginRight: "auto" }}><Btn kind="danger" onClick={del} disabled={busy}>Delete</Btn></div>}
          <Btn kind="ghost" onClick={onClose} disabled={busy}>Cancel</Btn>
          <button type="submit" disabled={busy || (!!edit.row && !dirty)}
            style={{ background: T.accent, color: T.bg, border: "none", borderRadius: 6, padding: "8px 18px", minHeight: isMobile ? 44 : undefined, fontSize: 13, fontWeight: 700, fontFamily: font, cursor: "pointer", opacity: busy || (!!edit.row && !dirty) ? 0.5 : 1 }}>
            {busy ? "Saving…" : edit.row ? "Save" : "Add"}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}
