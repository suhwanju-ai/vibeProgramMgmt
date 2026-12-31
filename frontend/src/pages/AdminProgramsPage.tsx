import { useLocation } from "react-router";

import { AdminHeader } from "../features/admin/AdminHeader";
import { useRecheckMember, useSession } from "../features/auth/session";
import { ProgramList } from "../features/programs/ProgramList";
import { usePageNotice } from "../page-notice";

/** 프로그램 관리 (4단계 UX 스펙 4장) */
export function AdminProgramsPage() {
  const { search } = useLocation();
  // 로그인이 끝난 쿠키에는 방문자용 목록이 오므로 조건이 바뀔 때마다 확인한다.
  useRecheckMember(search);
  const session = useSession();
  const notice = usePageNotice();

  // RequireAdmin 아래에서만 연다.
  if (session.status !== "member") return null;
  return (
    <div className="flex flex-col gap-6">
      <AdminHeader
        title="프로그램 관리"
        description="공개 범위와 관계없이 등록된 모든 프로그램을 관리합니다."
      />
      <ProgramList scope="admin" isMember adminId={session.me.id} initialNotice={notice} />
    </div>
  );
}
