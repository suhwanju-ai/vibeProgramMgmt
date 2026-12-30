import { AdminHeader } from "../features/admin/AdminHeader";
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
      <AdminHeader
        title="회원 관리"
        description="가입을 승인하고 회원의 상태를 관리합니다."
      />
      <MemberList adminId={session.me.id} />
    </div>
  );
}
