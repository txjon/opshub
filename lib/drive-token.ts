import { google } from "googleapis";
import { createClient as createAdmin } from "@supabase/supabase-js";

function getAuth() {
  let key: any;
  if (process.env.GOOGLE_SERVICE_ACCOUNT_KEY) {
    key = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_KEY);
  } else {
    const b64 = process.env.GOOGLE_SERVICE_ACCOUNT_KEY_B64 || "";
    key = JSON.parse(Buffer.from(b64, "base64").toString("utf-8"));
  }

  return new google.auth.GoogleAuth({
    credentials: key,
    scopes: ["https://www.googleapis.com/auth/drive"],
    clientOptions: { subject: "jon@housepartydistro.com" },
  });
}

export async function getDriveToken(): Promise<string> {
  const client = await getAuth().getClient();
  const token = await client.getAccessToken();
  return token.token!;
}

// Resolve the Drive root folder id for the active tenant. Per-company
// override is stored on companies.drive_folder_id (set after creating
// a tenant-specific folder + sharing it with the service account).
// Falls back to the global GOOGLE_DRIVE_ROOT_FOLDER_ID env var when:
//   • no row override is set, OR
//   • we're outside a request lifecycle (cron, background, build)
//   • lookup fails for any reason
// HPD continues to use the env var fallback so existing files don't
// move. IHM (and any future tenant) gets a per-row folder id.
export async function getTenantRootFolderId(): Promise<string> {
  const fallback = process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID!;
  try {
    const { getActiveCompany } = await import("./company");
    const company = await getActiveCompany();
    return (company as any).drive_folder_id || fallback;
  } catch {
    return fallback;
  }
}

// THE find-or-create for every OpsHub folder (the googleapis copies in
// google-drive / drive-cleanup were folded in here, Dec 15 2026).
//
// Race-safe. Several uploads at once each saw no client folder and each made
// one: Cody Webster ended up with three (Nov 24 2026, line-sheet batch). Now:
//   - same-process callers share one in-flight lookup per parent + name;
//   - across processes, a creator re-lists after creating and everyone
//     converges on the OLDEST same-name folder; a losing creator trashes the
//     empty folder it just made;
//   - lookups prefer the oldest match, so any duplicate that slips through
//     stops receiving files.
const DRIVE = "https://www.googleapis.com/drive/v3/files";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const inflightFolders = new Map<string, Promise<string>>();

type FolderRow = { id: string; name: string; createdTime: string };
const oldestFirst = (a: FolderRow, b: FolderRow) => a.createdTime.localeCompare(b.createdTime) || a.id.localeCompare(b.id);

// Every folder under parent whose TRIMMED, case-folded name matches, oldest
// first. Loose on purpose: a client folder named "Sike Ops " (trailing space,
// 2023) missed an exact search and a second "Sike Ops" got minted (Sep 17 2026).
async function sameNameFolders(token: string, name: string, parentId: string): Promise<FolderRow[]> {
  const want = name.trim().toLowerCase();
  const q = encodeURIComponent(`'${parentId}' in parents and mimeType='${FOLDER_MIME}' and trashed=false`);
  const out: FolderRow[] = [];
  let pageToken = "";
  do {
    const res = await fetch(`${DRIVE}?q=${q}&fields=nextPageToken,files(id,name,createdTime)&pageSize=1000&spaces=drive${pageToken ? `&pageToken=${pageToken}` : ""}`, { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json();
    if (!res.ok) throw new Error(`Drive folder lookup failed: ${data?.error?.message || res.status}`);
    for (const f of (data.files || []) as FolderRow[]) if (String(f.name).trim().toLowerCase() === want) out.push(f);
    pageToken = data.nextPageToken || "";
  } while (pageToken);
  return out.sort(oldestFirst);
}

async function findOrCreateFolderOnce(token: string, name: string, parentId: string): Promise<string> {
  const found = await sameNameFolders(token, name, parentId);
  if (found.length) return found[0].id;

  const createRes = await fetch(DRIVE, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] }),
  });
  const created = await createRes.json();
  if (!createRes.ok || !created?.id) throw new Error(`Drive folder create failed: ${created?.error?.message || createRes.status}`);

  // Converge: give a concurrent creator's folder a moment to show up in
  // listings, then keep the oldest. Ours is brand new and empty (nothing has
  // its id yet), so trashing it loses nothing.
  await new Promise(r => setTimeout(r, 600));
  const all = await sameNameFolders(token, name, parentId).catch(() => [] as FolderRow[]);
  const winner = all[0];
  if (winner && winner.id !== created.id) {
    await fetch(`${DRIVE}/${created.id}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ trashed: true }),
    }).catch(() => {});
    return winner.id;
  }
  return created.id;
}

export function findOrCreateFolder(token: string, name: string, parentId: string): Promise<string> {
  const key = `${parentId}\u0000${name.trim().toLowerCase()}`;
  const hit = inflightFolders.get(key);
  if (hit) return hit;
  const p = findOrCreateFolderOnce(token, name, parentId).finally(() => inflightFolders.delete(key));
  inflightFolders.set(key, p);
  return p;
}

// Returns true if the folder exists, isn't trashed, and we can read it.
// Used to validate a stashed folder id before reusing it — covers the
// case where a user trashed the folder from the Drive UI. When this
// returns false, the caller clears the stash and re-walks the path.
async function isFolderUsable(token: string, folderId: string): Promise<boolean> {
  try {
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${folderId}?fields=id,trashed`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return false;
    const info = await res.json();
    return !info.trashed;
  } catch { return false; }
}

export async function getItemFolderIdDirect(token: string, clientName: string, projectTitle: string, itemName: string): Promise<string> {
  const rootId = await getTenantRootFolderId();
  const clientFolder = await findOrCreateFolder(token, clientName, rootId);
  const projectFolder = await findOrCreateFolder(token, projectTitle, clientFolder);
  const itemFolder = await findOrCreateFolder(token, itemName, projectFolder);
  return itemFolder;
}

// Item-ID-aware folder resolution. Reads drive_folder_id stashed on
// clients/jobs/items rows so a rename of the underlying name doesn't
// cause the next upload to split files into a new sibling folder.
// First call for any row walks Client → Project → Item, find-or-creates
// each, stashes the resulting ids back. Subsequent calls short-circuit.
export async function getItemFolderIdForItem(token: string, itemId: string): Promise<string> {
  const admin = createAdmin(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  const { data: item, error } = await admin
    .from("items")
    .select("id, name, drive_folder_id, jobs:job_id(id, title, drive_folder_id, clients:client_id(id, name, drive_folder_id))")
    .eq("id", itemId)
    .single();
  if (error || !item) throw new Error("Item not found");

  const job = (item as any).jobs;
  const client = job?.clients;
  if (!job || !client) throw new Error("Item is missing job/client context");

  // Already stashed — verify it's still usable (not trashed in Drive UI)
  // before short-circuiting. If unusable, fall through and rebuild.
  if ((item as any).drive_folder_id) {
    if (await isFolderUsable(token, (item as any).drive_folder_id)) {
      return (item as any).drive_folder_id as string;
    }
    // Stale stash — clear it so we re-walk and re-stash below.
    await admin.from("items").update({ drive_folder_id: null }).eq("id", (item as any).id);
  }

  const rootId = await getTenantRootFolderId();

  // Client folder — reuse stashed id only if still usable, else rebuild.
  let clientFolderId: string | null = client.drive_folder_id;
  if (clientFolderId && !(await isFolderUsable(token, clientFolderId))) {
    await admin.from("clients").update({ drive_folder_id: null }).eq("id", client.id);
    clientFolderId = null;
  }
  if (!clientFolderId) {
    clientFolderId = await findOrCreateFolder(token, client.name || "Unknown Client", rootId);
    await admin.from("clients").update({ drive_folder_id: clientFolderId }).eq("id", client.id);
  }

  // Project folder — same pattern.
  let projectFolderId: string | null = job.drive_folder_id;
  if (projectFolderId && !(await isFolderUsable(token, projectFolderId))) {
    await admin.from("jobs").update({ drive_folder_id: null }).eq("id", job.id);
    projectFolderId = null;
  }
  if (!projectFolderId) {
    projectFolderId = await findOrCreateFolder(token, job.title || "Untitled Project", clientFolderId);
    await admin.from("jobs").update({ drive_folder_id: projectFolderId }).eq("id", job.id);
  }

  // Item folder.
  const itemFolderId = await findOrCreateFolder(token, (item as any).name || "Untitled Item", projectFolderId);
  await admin.from("items").update({ drive_folder_id: itemFolderId }).eq("id", (item as any).id);

  return itemFolderId;
}

// Rename a Drive folder in place. Keeps the folder ID intact so any
// stored references (links on item rows, PO drive_link, etc.) stay
// valid. Used by the /api/drive/rename hook after a name change on
// clients / jobs / items.
export async function renameDriveFolder(token: string, folderId: string, newName: string): Promise<void> {
  const safeName = (newName || "Untitled").trim().replace(/[\/\\]+/g, "-").slice(0, 120) || "Untitled";
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${folderId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name: safeName }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Drive rename failed (${res.status}): ${text.slice(0, 300)}`);
  }
}

export async function getPackingSlipFolderId(token: string, clientName: string, projectTitle: string): Promise<string> {
  const rootId = await getTenantRootFolderId();
  const clientFolder = await findOrCreateFolder(token, clientName, rootId);
  const projectFolder = await findOrCreateFolder(token, projectTitle, clientFolder);
  const slipFolder = await findOrCreateFolder(token, "Packing Slips", projectFolder);
  return slipFolder;
}

export async function getReceivingFolderId(token: string, shipmentLabel: string): Promise<string> {
  const rootId = await getTenantRootFolderId();
  const receivingFolder = await findOrCreateFolder(token, "Receiving", rootId);
  const shipmentFolder = await findOrCreateFolder(token, shipmentLabel, receivingFolder);
  return shipmentFolder;
}

// Creates (or finds) a nested folder tree under OpsHub Files root.
// Pass ["Art Studio", "Client Name", "Brief Title"] → returns final folder id.
// Sanitizes each segment (Drive doesn't like empty names).
export async function getOrCreateNestedFolder(token: string, segments: string[]): Promise<string> {
  const rootId = await getTenantRootFolderId();
  let parent = rootId;
  for (const raw of segments) {
    const name = (raw || "Untitled").trim().replace(/[\/\\]+/g, "-").slice(0, 120) || "Untitled";
    parent = await findOrCreateFolder(token, name, parent);
  }
  return parent;
}

// ── Private documents (Sep 19 2026) ─────────────────────────────────────────
// Client paperwork (tax exemption, W9, MSA) must never be world-readable.
// These live in their own tree outside the main archive: My Drive /
// HPD Private Documents /
// {Client} / {Kind}. Staff read them through OpsHub, never a Drive link.
export const PRIVATE_DOCS_ROOT = "HPD Private Documents";

export async function getPrivateDocFolder(token: string, segments: string[]): Promise<string> {
  let parent = await findOrCreateFolder(token, PRIVATE_DOCS_ROOT, "root");
  for (const raw of segments) {
    const name = (raw || "Untitled").trim().replace(/[\/\\]+/g, "-").slice(0, 120) || "Untitled";
    parent = await findOrCreateFolder(token, name, parent);
  }
  return parent;
}

// ── Sent documents archive (Sep 14 2026) ────────────────────────────────────
// The PO PDF used to exist only as an email attachment: regenerated on every
// view, never stored. When a vendor held a stale copy (ICON, HPD-2609-002) or
// a job lost its PO ship date, there was nothing to look at. Every PO that
// goes out is now filed under {Client}/{Project}/Sent POs/ exactly as sent.
export async function getSentPoFolderId(token: string, clientName: string, projectTitle: string): Promise<string> {
  const rootId = await getTenantRootFolderId();
  const clientFolder = await findOrCreateFolder(token, clientName || "Unknown Client", rootId);
  const projectFolder = await findOrCreateFolder(token, projectTitle || "Untitled Project", clientFolder);
  return findOrCreateFolder(token, "Sent POs", projectFolder);
}

// Multipart upload via REST. Grants no sharing at all — as of Sep 2026 neither
// does lib/google-drive.uploadFile.
export async function uploadFileDirect(token: string, folderId: string, fileName: string, mimeType: string, buffer: Buffer): Promise<{ fileId: string; webViewLink: string }> {
  const boundary = "opshub_" + Date.now().toString(36);
  const meta = JSON.stringify({ name: fileName, parents: [folderId] });
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`),
    buffer,
    Buffer.from(`\r\n--${boundary}--`),
  ]);
  const res = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": `multipart/related; boundary=${boundary}` },
    body,
  });
  if (!res.ok) throw new Error(`Drive upload failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  return { fileId: data.id, webViewLink: data.webViewLink || `https://drive.google.com/file/d/${data.id}/view` };
}
