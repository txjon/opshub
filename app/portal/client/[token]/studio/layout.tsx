import { ReactNode } from "react";
import { plannerInstead } from "../_shared/old-studio-door";

export const dynamic = "force-dynamic";

export default async function OldStudioDoor({ children, params }: { children: ReactNode; params: { token: string } }) {
  await plannerInstead(params.token);
  return <>{children}</>;
}
