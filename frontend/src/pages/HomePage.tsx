import { Link } from "react-router";

import { buttonClass, textLinkClass } from "../components/button-class";
import { ErrorScreen } from "../components/ErrorScreen";
import { PageHeading } from "../components/PageHeading";
import { Panel } from "../components/Panel";
import { StatusNotice } from "../components/StatusNotice";
import { type GithubToken, useSession } from "../features/auth/session";
import { usePageNotice } from "../page-notice";

function GithubTokenSummary({ token }: { token: GithubToken }) {
  if (token.registered) {
    return (
      <Panel title="GitHub 토큰이 등록되어 있습니다">
        <div className="flex flex-col gap-2">
          <p>
            끝 4자리 <span className="font-mono">{token.last4}</span>
          </p>
          <p>
            <Link to="/my/settings" className={textLinkClass}>
              내 설정에서 관리
            </Link>
          </p>
        </div>
      </Panel>
    );
  }
  return (
    <Panel title="GitHub 토큰을 미리 등록할 수 있습니다">
      <p className="text-muted">자동 정리 기능이 열리면 이 토큰으로 저장소를 읽습니다.</p>
      <div>
        <Link to="/my/settings" className={buttonClass("primary")}>
          토큰 등록하기
        </Link>
      </div>
    </Panel>
  );
}

/** 임시 홈. 2단계에서 프로그램 목록으로 바꾼다. */
export function HomePage() {
  const session = useSession();
  const notice = usePageNotice();

  if (session.status === "loading") return null;
  if (session.status === "unknown") {
    return <ErrorScreen error={session.error} onRetry={session.retry} />;
  }
  if (session.status === "member") {
    return (
      <div className="flex flex-col gap-4 md:py-12">
        <PageHeading screenName="홈">{session.me.name}님, 안녕하세요</PageHeading>
        {notice && <StatusNotice tone={notice.tone}>{notice.message}</StatusNotice>}
        <div>
          <Link to="/programs/new" className={buttonClass("primary")}>
            프로그램 등록
          </Link>
        </div>
        <div className="mt-2 max-w-settings">
          <GithubTokenSummary token={session.me.github_token} />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 md:py-12">
      <PageHeading screenName="홈">
        웹사이트, 프로그램, 앱을 한곳에서 관리하세요
      </PageHeading>
      <p className="text-muted">
        프로그램 목록은 준비 중입니다. 지금은 가입과 로그인을 할 수 있습니다.
      </p>
      <div className="mt-2 flex flex-col gap-3 md:flex-row">
        <Link to="/signup" className={buttonClass("primary")}>
          가입 신청
        </Link>
        <Link to="/login" className={buttonClass("secondary")}>
          로그인
        </Link>
      </div>
    </div>
  );
}
