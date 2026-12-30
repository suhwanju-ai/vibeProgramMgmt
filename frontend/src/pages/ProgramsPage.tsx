import { Link, useLocation } from "react-router";

import { buttonClass } from "../components/button-class";
import { ErrorScreen } from "../components/ErrorScreen";
import { Icon } from "../components/Icon";
import { PageHeader } from "../components/PageHeader";
import { PageHeading } from "../components/PageHeading";
import { StatusNotice } from "../components/StatusNotice";
import { useRecheckMember, useSession } from "../features/auth/session";
import { CatalogStats } from "../features/programs/CatalogStats";
import { ProgramList } from "../features/programs/ProgramList";
import { usePageNotice } from "../page-notice";

/** 프로그램 목록 (UX 스펙 4장). 방문자도 쓴다. */
export function ProgramsPage() {
  const { search } = useLocation();
  // 조건만 바꿔도 목록을 새로 부르므로, 그때마다 방문자용 결과가 온 것은 아닌지 확인한다.
  useRecheckMember(search);
  const session = useSession();
  const notice = usePageNotice();

  if (session.status === "loading") return null;
  // 방문자용 목록인지 회원용 목록인지 말할 수 없으므로 먼저 확인한다.
  if (session.status === "unknown") {
    return <ErrorScreen error={session.error} onRetry={session.retry} />;
  }
  const isMember = session.status === "member";
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="DISCOVER · PROGRAM LIBRARY"
        description={
          isMember
            ? "사람들이 만든 웹사이트, 프로그램, 앱을 한곳에서 찾아보세요."
            : "웹사이트, 로컬 프로그램, 앱을 찾아보세요. 로그인하면 회원 공개 프로그램도 볼 수 있습니다."
        }
        action={
          isMember && (
            <Link to="/programs/new" className={buttonClass("primary")}>
              <Icon name="plus" className="size-4.5" />
              프로그램 등록
            </Link>
          )
        }
      >
        <PageHeading screenName="프로그램">프로그램</PageHeading>
      </PageHeader>
      {notice && <StatusNotice tone={notice.tone}>{notice.message}</StatusNotice>}
      <CatalogStats isMember={isMember} />
      {/* 사람이 바뀌면 새로 만들어 이전 사람의 카드와 입력하던 글을 남기지 않는다. */}
      <ProgramList
        key={isMember ? session.me.id : "visitor"}
        scope="all"
        isMember={isMember}
      />
    </div>
  );
}
