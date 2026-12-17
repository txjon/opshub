"use client";
// Shared pieces for The Business pages: the Office look (T tokens, flat
// uppercase labels, mono numbers), one table that becomes cards on a phone.
import type { CSSProperties, KeyboardEvent, ReactNode } from "react";
import { T, font, mono } from "@/lib/theme";
import { useIsMobile } from "@/lib/useIsMobile";
import { UNASSIGNED } from "@/lib/business";
import type { Business } from "./useBusiness";

export const num: CSSProperties = { fontFamily: mono, fontVariantNumeric: "tabular-nums" };

export function Page({ title, sub, action, biz, children }: { title: string; sub: string; action?: ReactNode; biz: Business; children: ReactNode }) {
  return (
    <div style={{ fontFamily: font, color: T.text, maxWidth: 1100, margin: "0 auto", paddingBottom: 40 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <h1 style={{ fontSize: 22, fontWeight: 700, letterSpacing: "-0.02em", margin: 0 }}>{title}</h1>
        {action && <div style={{ marginLeft: "auto" }}>{action}</div>}
      </div>
      <p style={{ fontSize: 12, color: T.faint, margin: "4px 0 18px", maxWidth: "72ch", lineHeight: 1.5 }}>{sub}</p>
      {biz.err && <div role="alert" style={{ color: T.red, fontSize: 13, fontWeight: 700, marginBottom: 12 }}>{biz.err}</div>}
      {biz.data ? children : !biz.err && <div style={{ color: T.faint, fontSize: 13, padding: "30px 0" }}>Loading…</div>}
    </div>
  );
}

export function Btn({ children, onClick, kind = "primary", disabled }: { children: ReactNode; onClick: () => void; kind?: "primary" | "ghost" | "danger"; disabled?: boolean }) {
  const isMobile = useIsMobile();
  const look = kind === "primary"
    ? { background: T.accent, color: T.bg, border: `1px solid ${T.accent}` }
    : { background: "transparent", color: kind === "danger" ? T.red : T.muted, border: `1px solid ${T.border}` };
  return (
    <button type="button" onClick={onClick} disabled={disabled}
      style={{ ...look, borderRadius: 6, padding: "8px 16px", minHeight: isMobile ? 44 : undefined, fontSize: 13, fontWeight: 700, cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.5 : 1, fontFamily: font }}>
      {children}
    </button>
  );
}

export function Tag({ children, color = T.muted }: { children: ReactNode; color?: string }) {
  return <span style={{ fontSize: 10, fontWeight: 800, letterSpacing: "0.06em", textTransform: "uppercase", color, whiteSpace: "nowrap" }}>{children}</span>;
}
export const OwnerTag = ({ owner }: { owner: string }) => <Tag color={owner === UNASSIGNED ? T.amber : T.muted}>{owner}</Tag>;

export function SectionHead({ title, sub }: { title: string; sub?: string }) {
  return (
    <div style={{ display: "flex", alignItems: "baseline", gap: 10, margin: "26px 0 10px", flexWrap: "wrap" }}>
      <h2 style={{ fontSize: 15, fontWeight: 700, margin: 0, letterSpacing: "-0.01em" }}>{title}</h2>
      {sub && <span style={{ fontSize: 12, color: T.faint }}>{sub}</span>}
    </div>
  );
}

export function Note({ children }: { children: ReactNode }) {
  return (
    <div style={{ borderLeft: `3px solid ${T.purple}`, paddingLeft: 10, marginTop: 10 }}>
      <Tag color={T.purple}>Note</Tag>
      <div style={{ fontSize: 12.5, color: T.muted, lineHeight: 1.5, marginTop: 2 }}>{children}</div>
    </div>
  );
}

// Whole surface is the tap target, by mouse or keyboard.
export const tap = (onClick: () => void) => ({
  onClick, role: "button" as const, tabIndex: 0,
  onKeyDown: (e: KeyboardEvent) => {
    if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onClick(); }
  },
});

export function TapCard({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <div {...tap(onClick)} className="biz-tap"
      style={{ background: T.card, border: `1px solid ${T.border}`, borderRadius: 10, padding: "13px 16px", cursor: "pointer" }}>
      {children}
    </div>
  );
}
export const TapStyles = () => (
  <style dangerouslySetInnerHTML={{ __html: `.biz-tap{outline:2.5px solid transparent;outline-offset:-1px}.biz-tap:hover,.biz-tap:focus-visible{outline-color:${T.text}}.biz-row:hover,.biz-row:focus-visible{background:${T.surface};outline:none}` }} />
);

export type Col<R> = {
  head: string; right?: boolean; wrap?: boolean; cell: (r: R) => ReactNode;
  /** Where it goes on a phone: the headline, its right side, or the line below. */
  phone: "lead" | "side" | "sub" | "hide";
};

export function Table<R extends { id: string }>({ cols, rows, onPick, empty }: { cols: Col<R>[]; rows: R[]; onPick: (r: R) => void; empty: string }) {
  const isMobile = useIsMobile();
  const shell: CSSProperties = { border: `1px solid ${T.border}`, borderRadius: 10, background: T.card, overflowX: "auto" };
  if (!rows.length) return <div style={{ ...shell, padding: "22px 14px", color: T.faint, fontSize: 12.5 }}>{empty}</div>;
  if (isMobile) {
    const at = (p: Col<R>["phone"]) => cols.filter(c => c.phone === p);
    return (
      <div style={shell}>
        <TapStyles />
        {rows.map((r, i) => (
          <div key={r.id} {...tap(() => onPick(r))} className="biz-row" style={{ padding: "12px 14px", borderTop: i ? `1px solid ${T.border}` : "none", cursor: "pointer" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12 }}>
              <div style={{ fontSize: 14, fontWeight: 700, minWidth: 0 }}>{at("lead").map(c => <span key={c.head}>{c.cell(r)}</span>)}</div>
              <div style={{ fontSize: 13, whiteSpace: "nowrap" }}>{at("side").map(c => <span key={c.head}>{c.cell(r)}</span>)}</div>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "3px 12px", fontSize: 12, color: T.muted, marginTop: 4 }}>
              {at("sub").map(c => <span key={c.head}>{c.cell(r)}</span>)}
            </div>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div style={shell}>
      <TapStyles />
      <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 680, fontSize: 12.5 }}>
        <thead><tr>
          {cols.map(c => (
            <th key={c.head} style={{ fontSize: 9, fontWeight: 800, letterSpacing: "0.09em", textTransform: "uppercase", color: T.faint, textAlign: c.right ? "right" : "left", padding: "11px 14px", borderBottom: `1px solid ${T.border}`, whiteSpace: "nowrap" }}>{c.head}</th>
          ))}
        </tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.id} {...tap(() => onPick(r))} role={undefined} className="biz-row" style={{ cursor: "pointer" }}>
              {cols.map(c => (
                <td key={c.head} style={{ padding: "10px 14px", borderTop: i ? `1px solid ${T.border}` : "none", textAlign: c.right ? "right" : "left", whiteSpace: c.wrap ? "normal" : "nowrap", verticalAlign: "baseline" }}>{c.cell(r)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Filter({ value, onChange, all, options, label }: { value: string; onChange: (v: string) => void; all: string; options: [string, string][]; label: string }) {
  return (
    <select value={value} onChange={e => onChange(e.target.value)} aria-label={label}
      style={{ flex: "0 1 auto", minWidth: 0, background: T.card, color: T.text, border: `1px solid ${T.border}`, borderRadius: 12, padding: "9px 14px", fontSize: 13, fontWeight: 700, fontFamily: font, cursor: "pointer" }}>
      <option value="">{all}</option>
      {options.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
    </select>
  );
}
