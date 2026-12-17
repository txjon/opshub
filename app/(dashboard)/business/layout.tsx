import { redirect } from "next/navigation";
import { godGate } from "@/lib/god";

// The Business: is_god only. Middleware enforces it first; this holds if the
// middleware's profile read fails (it fails open). The rows themselves are
// locked in the database too (mig 231).
export const dynamic = "force-dynamic";

export default async function BusinessLayout({ children }: { children: React.ReactNode }) {
  const gate = await godGate();
  if (gate !== "ok") redirect(gate === "signed_out" ? "/login" : "/house");
  return <>{children}</>;
}
