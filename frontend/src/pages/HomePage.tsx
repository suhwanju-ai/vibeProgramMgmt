import { Link } from "react-router";

import { buttonClass } from "../components/button-class";
import { ErrorScreen } from "../components/ErrorScreen";
import { PageHeading } from "../components/PageHeading";
import { useSession } from "../features/auth/session";

/**
 * 임시 홈. 2단계에서 프로그램 목록으로 바꾼다.
 * 회원의 GitHub 토큰 패널은 내 설정을 만드는 #6에서 더한다.
 */
export function HomePage() {
  const session = useSession();

  if (session.status === "loading") return null;
  if (session.status === "unknown") {
    return <ErrorScreen error={session.error} onRetry={session.retry} />;
  }
  if (session.status === "member") {
    return (
      <div className="flex flex-col gap-4 md:py-12">
        <PageHeading screenName="홈">{session.me.name}님, 안녕하세요</PageHeading>
        <p className="text-muted">프로그램 등록과 목록은 준비 중입니다.</p>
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
