import { useState } from "react";

import { useSession } from "../auth/session";
import { describeRetryAt, type ImportJob } from "./import-job";
import { NewTabLink } from "./NewTabLink";

const registerToken = <NewTabLink to="/my/settings">토큰 등록하기</NewTabLink>;

/** `error_code`마다 덧붙이는 안내 (UX 스펙 5.1) */
function FailureHint({ job, hasToken }: { job: ImportJob; hasToken: boolean }) {
  // 다시 그려도 바뀌지 않게 한 번만 계산한다.
  const [retryAt] = useState(() => describeRetryAt(job.retry_at, new Date()));
  switch (job.error_code) {
    case "GITHUB_REPO_NOT_FOUND":
      return hasToken ? (
        <p>주소와, 등록한 토큰에 이 저장소의 읽기 권한이 있는지 확인해 주세요.</p>
      ) : (
        <>
          <p>비공개 저장소라면 본인의 GitHub 토큰이 필요합니다.</p>
          {registerToken}
        </>
      );
    case "GITHUB_TOKEN_INVALID":
      return <NewTabLink to="/my/settings">내 설정 열기</NewTabLink>;
    case "GITHUB_RATE_LIMITED":
      return (
        <>
          {retryAt && <p>{retryAt}</p>}
          {!hasToken && (
            <>
              <p>본인의 GitHub 토큰을 등록하면 호출 한도가 늘어납니다.</p>
              {registerToken}
            </>
          )}
        </>
      );
    case "GITHUB_FORBIDDEN":
      return <p>조직의 저장소라면 토큰 사용이 승인되어 있는지 확인해 주세요.</p>;
    default:
      return null;
  }
}

/** 자동 정리가 실패한 까닭. 코드 이름은 보여 주지 않는다. */
export function ImportFailure({ job }: { job: ImportJob }) {
  const session = useSession();
  const hasToken = session.status === "member" && session.me.github_token.registered;
  return (
    <>
      <h3 className="text-heading">자동 정리를 하지 못했습니다</h3>
      <p>{job.message ?? "일시적인 오류입니다. 잠시 뒤 다시 시도해 주세요."}</p>
      <FailureHint job={job} hasToken={hasToken} />
    </>
  );
}
