import { useSession } from "../features/auth/session";
import { ProgramForm } from "../features/programs/ProgramForm";

export function NewProgramPage() {
  const session = useSession();
  // RequireMember 아래에서만 연다.
  if (session.status !== "member") return null;
  return <ProgramForm memberId={session.me.id} />;
}
