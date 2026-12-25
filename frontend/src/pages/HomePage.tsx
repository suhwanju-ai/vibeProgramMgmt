import { Link } from "react-router";

import { buttonClass } from "../components/button-class";
import { PageHeading } from "../components/PageHeading";

/** 임시 홈. 로그인 버튼과 회원용 내용은 #3에서 더하고, 2단계에서 프로그램 목록으로 바꾼다. */
export function HomePage() {
  return (
    <div className="flex flex-col gap-4 md:py-12">
      <PageHeading screenName="홈">
        웹사이트, 프로그램, 앱을 한곳에서 관리하세요
      </PageHeading>
      <p className="text-muted">
        프로그램 목록은 준비 중입니다. 지금은 가입을 신청할 수 있습니다.
      </p>
      <div className="mt-2 flex flex-col gap-3 md:flex-row">
        <Link to="/signup" className={buttonClass("primary")}>
          가입 신청
        </Link>
      </div>
    </div>
  );
}
