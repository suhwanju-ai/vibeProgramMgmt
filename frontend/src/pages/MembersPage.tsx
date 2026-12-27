import { PageHeading } from "../components/PageHeading";
import { MemberList } from "../features/admin/MemberList";
import { useRecheckMember, useSession } from "../features/auth/session";

/** 회원 관리 (4단계 UX 스펙 3장) */
export function MembersPage() {
  const session = useSession();
  useRecheckMember();
  // RequireAdmin 아래에서만 연다.
  if (session.status !== "member") return null;
  return (
    <div className="flex flex-col gap-6">
      <PageHeading screenName="회원 관리">회원 관리</PageHeading>
      <MemberList adminId={session.me.id} />
    </div>
  );
}
