// The Action list's shapes and names (lib/action-list), in a file with no
// server code so The House page (a browser component) can import them.
// owner: who acts on it (Jon, Dec 1: Drake runs production and invoicing,
// Taylor art and quotes, Abigail billing after the fact; Corey the Studio,
// Goose the warehouse). dept: the department button it counts under.
// href: where the row's button goes when it isn't the job. gate: a page the
// viewer must be able to open to see the flag on The House (money).
export type Owner = "Drake" | "Taylor" | "Abigail" | "Corey" | "Goose";
export const OWNERS: Owner[] = ["Drake", "Taylor", "Abigail", "Corey", "Goose"];
export type Dept = "intake" | "projects" | "studio" | "production" | "releases" | "billing";
export const DEPTS: { key: Dept; label: string; href: string }[] = [
  { key: "intake", label: "Intake", href: "/intake" },
  { key: "projects", label: "Projects", href: "/projects" },
  { key: "studio", label: "The Studio", href: "/studio" },
  { key: "production", label: "Production", href: "/production2" },
  { key: "releases", label: "Releases", href: "/drops" },
  { key: "billing", label: "Billing", href: "/billing" },
];
// screenOnly: a backlog that belongs on The House, never in the email
export type Flag = { rank: 0 | 1 | 2 | 3; tag: string; line: string; owner: Owner; dept: Dept; href?: string; button?: string; gate?: string; clearKey?: string; screenOnly?: boolean };
export type ActionRow = { key: string; jobId: string | null; jobNumber: string; client: string; title: string; flags: Flag[]; rank: number; thumb: string | null; href: string };
export type ActionList = { rows: ActionRow[]; onHold: { count: number; oldestDays: number } };

export const SECTIONS = ["Needs you today", "Coming up", "In the queue", "What's up with these?"];
