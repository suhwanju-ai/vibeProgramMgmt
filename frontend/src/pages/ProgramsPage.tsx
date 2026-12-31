import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";

import { buttonClass, textLinkClass } from "../components/button-class";
import { ErrorScreen } from "../components/ErrorScreen";
import { Icon } from "../components/Icon";
import { PageHeader } from "../components/PageHeader";
import { PageHeading } from "../components/PageHeading";
import { StatusNotice } from "../components/StatusNotice";
import {
  clearLoginNotice,
  getLoginNotice,
  useRecheckMember,
  useSession,
} from "../features/auth/session";
import { CatalogStats } from "../features/programs/CatalogStats";
import { favoritesPath } from "../features/programs/favorites";
import { ProgramList } from "../features/programs/ProgramList";
import { usePageNotice } from "../page-notice";

/**
 * 직접 로그아웃하고 온 방문자에게 한 번 알린다. 방문자가 된 것을 본 뒤에만 알림을 가져간다.
 * 주소가 먼저 바뀌고 회원 정보가 나중에 지워지므로, 일찍 가져가면 세션이 끊긴 것으로 보인다.
 */
function useLoggedOutNotice(isVisitor: boolean) {
  const queryClient = useQueryClient();
  const ref = useRef<HTMLParagraphElement>(null);
  const [shown, setShown] = useState(false);
  if (isVisitor && !shown && getLoginNotice(queryClient) === "logged-out") setShown(true);
  // 화면을 연 채로 다시 로그인했다가 로그아웃해도 알림을 가져가게 되돌린다.
  if (!isVisitor && shown) setShown(false);

  useEffect(() => {
    if (!shown) return;
    clearLoginNotice(queryClient);
    // 누른 `로그아웃` 버튼이 사라져 초점이 갈 곳이 없다.
    ref.current?.focus({ preventScroll: true });
  }, [shown, queryClient]);
  return { shown, ref };
}

/** 프로그램 목록 (UX 스펙 4장). 방문자도 쓴다. */
export function ProgramsPage() {
  const { search } = useLocation();
  // 조건만 바꿔도 목록을 새로 부르므로, 그때마다 방문자용 결과가 온 것은 아닌지 확인한다.
  useRecheckMember(search);
  const session = useSession();
  const notice = usePageNotice();
  const loggedOut = useLoggedOutNotice(session.status === "visitor");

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
          isMember ? (
            <>
              <p>사람들이 만든 웹사이트, 프로그램, 앱을 한곳에서 찾아보세요.</p>
              {/* 아래쪽 탭에는 즐겨찾기가 없다. */}
              <Link to={favoritesPath()} className={`gap-1.5 md:hidden ${textLinkClass}`}>
                <Icon name="star" className="size-4" />
                즐겨찾기
              </Link>
            </>
          ) : (
            "웹사이트, 로컬 프로그램, 앱을 찾아보세요. 로그인하면 회원 공개 프로그램도 볼 수 있습니다."
          )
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
      {loggedOut.shown && <StatusNotice ref={loggedOut.ref}>로그아웃했습니다.</StatusNotice>}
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
