// A link that opens ONE picture (Nov 30 2026). Emails (the Planner digest)
// show pictures to whoever the email reaches; a portal token in the link
// would hand them the client's whole hub. A signed link names one Drive file
// and opens only that: /api/files/thumbnail?id=…&s=signFile(id). Keyed off a
// server-only secret, so it can't be forged; it never expires (old emails
// keep their pictures).
import { createHmac, timingSafeEqual } from "crypto";

const key = () => {
  const k = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!k) throw new Error("No signing key");
  return k;
};

export function signFile(driveId: string): string {
  return createHmac("sha256", key()).update(`file-link:${driveId}`).digest("base64url").slice(0, 32);
}

export function fileSigned(driveId: string, sig: string | null | undefined): boolean {
  if (!sig || !driveId) return false;
  const want = Buffer.from(signFile(driveId)), got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}
