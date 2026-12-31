import { useQuery } from "@tanstack/react-query";
import { useLocation } from "react-router";

import { AdminHeader } from "../features/admin/AdminHeader";
import { useRecheckMember, useSession } from "../features/auth/session";
import { AlertSummary } from "../features/checks/AlertSummary";
import { useAlerts } from "../features/checks/alerts";
import { programsPath, toSearch } from "../features/programs/conditions";
import { programCountQuery } from "../features/programs/program";
import { ProgramList } from "../features/programs/ProgramList";
import { usePageNotice } from "../page-notice";

/** 허용을 기다리는 사내 주소는 메뉴의 건수에 없어 목록의 `total`로 센다. */
const blockedCountQuery = programCountQuery(toSearch({ attention: "site_blocked" }));

/** 프로그램 관리 (4단계 UX 스펙 4장) */
export function AdminProgramsPage() {
  const { search } = useLocation();
  // 로그인이 끝난 쿠키에는 방문자용 목록이 오므로 조건이 바뀔 때마다 확인한다.
  useRecheckMember(search);
  const session = useSession();
  const notice = usePageNotice();
  const alerts = useAlerts();
  const blocked = useQuery(blockedCountQuery);

  // RequireAdmin 아래에서만 연다.
  if (session.status !== "member") return null;
  return (
    <div className="flex flex-col gap-6">
      <AdminHeader
        title="프로그램 관리"
        description="공개 범위와 관계없이 등록된 모든 프로그램을 관리합니다."
      />
      <AlertSummary
        links={[
          {
            label: "접속 장애",
            count: alerts?.down_sites ?? 0,
            to: programsPath({ attention: "site_down" }, "admin"),
          },
          {
            label: "점검 허용 대기",
            // 다시 세지 못했으면 옛 수도 보여 주지 않는다.
            count: blocked.isError ? 0 : (blocked.data ?? 0),
            to: programsPath({ attention: "site_blocked" }, "admin"),
          },
        ]}
      />
      <ProgramList scope="admin" isMember adminId={session.me.id} initialNotice={notice} />
    </div>
  );
}
