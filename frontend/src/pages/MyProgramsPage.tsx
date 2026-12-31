import { Link, useLocation } from "react-router";

import { buttonClass } from "../components/button-class";
import { Icon } from "../components/Icon";
import { PageHeader } from "../components/PageHeader";
import { PageHeading } from "../components/PageHeading";
import { StatusNotice } from "../components/StatusNotice";
import { useRecheckMember, useSession } from "../features/auth/session";
import { AlertSummary } from "../features/checks/AlertSummary";
import { useAlerts } from "../features/checks/alerts";
import { programsPath } from "../features/programs/conditions";
import { ProgramList } from "../features/programs/ProgramList";
import { StorageUsage } from "../features/programs/StorageUsage";
import { usePageNotice } from "../page-notice";

/** 본인이 등록한 프로그램과 저장 공간 (UX 스펙 9장) */
export function MyProgramsPage() {
  const { search } = useLocation();
  // 목록과 같이 로그인한 사람을 다시 확인한다. 저장 공간도 이때 새로 받는다.
  useRecheckMember(search);
  const session = useSession();
  const notice = usePageNotice();
  const alerts = useAlerts();

  // RequireMember 아래에서만 연다. 사람이 바뀌면 RequireMember가 화면을 새로 만든다.
  if (session.status !== "member") return null;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="YOUR WORKSPACE"
        description="공개 범위와 상관없이 내가 등록한 프로그램을 관리합니다."
        action={
          <Link to="/programs/new" className={buttonClass("primary")}>
            <Icon name="plus" className="size-4.5" />
            프로그램 등록
          </Link>
        }
      >
        <PageHeading screenName="내 프로그램">내 프로그램</PageHeading>
      </PageHeader>
      {notice && <StatusNotice tone={notice.tone}>{notice.message}</StatusNotice>}
      <div className="rounded-panel border border-line bg-surface p-4">
        <StorageUsage storage={session.me.storage} />
      </div>
      <AlertSummary
        links={[
          {
            label: "접속 장애",
            // 관리자의 수는 전체라서 이 목록과 맞지 않는다. 프로그램 관리에서 보인다.
            count: session.me.role === "admin" ? 0 : (alerts?.down_sites ?? 0),
            to: programsPath({ attention: "site_down" }, "mine"),
          },
          {
            label: "저장소 변경",
            count: alerts?.changed_repositories ?? 0,
            to: programsPath({ attention: "repository_changed" }, "mine"),
          },
        ]}
      />
      <ProgramList scope="mine" isMember />
    </div>
  );
}
