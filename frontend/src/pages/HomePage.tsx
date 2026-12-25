import { PageHeading } from "../components/PageHeading";

/** 임시 홈. 가입·로그인 안내는 #2와 #3에서 더하고, 2단계에서 프로그램 목록으로 바꾼다. */
export function HomePage() {
  return (
    <div className="flex flex-col gap-4 md:py-12">
      <PageHeading screenName="홈">
        웹사이트, 프로그램, 앱을 한곳에서 관리하세요
      </PageHeading>
      <p className="text-muted">프로그램 목록은 준비 중입니다.</p>
    </div>
  );
}
