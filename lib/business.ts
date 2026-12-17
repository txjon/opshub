// The Business: what the company owes on a schedule, what each cost bills to,
// and who runs each step. Pure logic; the pages under /business are views.
import type { Database } from "@/types/database";
import { addDays, daysUntilDay } from "@/lib/dates";

type Tables = Database["public"]["Tables"];
export type PaymentMethod = Tables["business_payment_methods"]["Row"];
export type Contact = Tables["business_contacts"]["Row"];
export type Obligation = Tables["business_obligations"]["Row"];
export type Task = Tables["business_tasks"]["Row"];
export type BusinessData = { methods: PaymentMethod[]; contacts: Contact[]; obligations: Obligation[]; tasks: Task[] };

export const FREQUENCIES = ["daily", "weekly", "monthly", "quarterly", "yearly"] as const;
export const CADENCES: [string, string][] = [
  ["monthly", "Monthly"], ["quarterly", "Quarterly"], ["semiannual", "Twice a year"], ["yearly", "Yearly"], ["usage", "As used"],
];
export const cadenceLabel = (c: string) => CADENCES.find(([k]) => k === c)?.[1] || c;
export const METHOD_STATUSES: [string, string][] = [["active", "Active"], ["closing", "Closing"], ["closed", "Closed"]];
export const UNASSIGNED = "Unassigned";

/** Whole dollars, sign before the symbol. */
export const money = (n: number) => (n < 0 ? "-$" : "$") + Math.abs(Math.round(n)).toLocaleString("en-US");
export const yearlyTotal = (rows: Obligation[]) => rows.reduce((a, o) => a + Number(o.annual_amount), 0);

/** The next day a monthly cost lands, today included. Short months clamp
 *  (the 31st lands on Feb 28). Null for anything without a monthly day. */
export function nextDue(o: Pick<Obligation, "cadence" | "day_of_month">, today: string): string | null {
  if (o.cadence !== "monthly" || !o.day_of_month) return null;
  const day = o.day_of_month;
  const [y, m] = today.split("-").map(Number);
  const land = (yy: number, mm: number) => {
    const last = new Date(yy, mm, 0).getDate(); // day 0 of the next month
    return `${yy}-${String(mm).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
  };
  const here = land(y, m);
  if (here >= today) return here;
  return m === 12 ? land(y + 1, 1) : land(y, m + 1);
}

/** Dated costs by day of month, then the undated ones, biggest first. */
export function sortObligations(rows: Obligation[]): Obligation[] {
  return [...rows].sort((a, b) =>
    (a.day_of_month ?? 99) - (b.day_of_month ?? 99) || Number(b.annual_amount) - Number(a.annual_amount) || a.vendor.localeCompare(b.vendor));
}

const STATUS_ORDER: Record<string, number> = { closing: 0, active: 1, closed: 2 };
/** Each method with what bills to it, the ones going away first. */
export function methodsWithLoad(d: BusinessData) {
  return d.methods
    .map(method => ({ method, bills: sortObligations(d.obligations.filter(o => o.payment_method_id === method.id)) }))
    .sort((a, b) => STATUS_ORDER[a.method.status] - STATUS_ORDER[b.method.status]
      || yearlyTotal(b.bills) - yearlyTotal(a.bills) || a.method.label.localeCompare(b.method.label));
}

/** Everything the overview says, from one place. */
export function overview(d: BusinessData, today: string, days = 14) {
  const horizon = addDays(today, days);
  const dying = methodsWithLoad(d).filter(x => x.method.status !== "active" && x.bills.length > 0);
  return {
    due: d.obligations
      .map(o => ({ o, on: nextDue(o, today) }))
      .filter((x): x is { o: Obligation; on: string } => !!x.on && x.on <= horizon)
      .sort((a, b) => a.on.localeCompare(b.on) || Number(b.o.annual_amount) - Number(a.o.annual_amount)),
    dying,
    stranded: dying.flatMap(x => x.bills),
    unowned: d.obligations.filter(o => o.owner === UNASSIGNED),
    gaps: sortTasks(d.tasks.filter(t => t.at_risk)),
    total: yearlyTotal(d.obligations),
  };
}

export function sortTasks(rows: Task[]): Task[] {
  const f = (t: Task) => FREQUENCIES.indexOf(t.frequency as typeof FREQUENCIES[number]);
  return [...rows].sort((a, b) => f(a) - f(b) || a.sort - b.sort || a.title.localeCompare(b.title));
}

export const inDays = (iso: string) => {
  const n = daysUntilDay(iso);
  return n == null ? "" : n === 0 ? "today" : n === 1 ? "tomorrow" : n < 0 ? `${-n}d ago` : `in ${n}d`;
};

/** Names already in use, for the owner and account pickers. */
export const distinct = (values: (string | null | undefined)[]) =>
  Array.from(new Set(values.filter((v): v is string => !!v))).sort((a, b) => a.localeCompare(b));

/** A typed web address as a safe link, or null if it isn't one. */
export function webUrl(raw: string): string | null {
  const s = raw.trim();
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`);
    return (u.protocol === "https:" || u.protocol === "http:") && u.hostname.includes(".") ? u.toString() : null;
  } catch { return null; }
}
