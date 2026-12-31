import { Link } from "react-router";

import { textLinkClass } from "../../components/button-class";
import type { RepositoryCheck } from "../programs/program";

/** 소유자가 내 설정에서 풀 수 있는 이유 */
const tokenErrors = [
  "TOKEN_NOT_ALLOWED",
  "GITHUB_REPO_NOT_FOUND",
  "GITHUB_TOKEN_NO_ACCESS",
  "GITHUB_TOKEN_INVALID",
];

interface RepositoryProblemProps {
  check: RepositoryCheck;
  isOwner: boolean;
  /** 이유 앞에 붙이는 말 */
  prefix?: string;
}

/** 저장소를 확인하지 못한 이유. `확인할 일`과 `자동 확인`이 함께 쓴다. */
export function RepositoryProblem({ check, isOwner, prefix = "" }: RepositoryProblemProps) {
  const { error_code, message } = check;
  if (error_code === null) return null;
  // 서버의 문구는 토큰의 주인에게 하는 말이라, 다른 관리자가 자기 토큰을 고치려 하게 된다.
  const reason =
    !isOwner && error_code === "GITHUB_TOKEN_INVALID"
      ? "소유자가 등록한 GitHub 토큰을 쓸 수 없습니다. 소유자가 다시 등록해야 합니다."
      : message;
  return (
    <>
      <p>
        {prefix}
        {reason}
      </p>
      {isOwner && tokenErrors.includes(error_code) && (
        <div>
          <Link to="/my/settings" className={textLinkClass}>
            내 설정에서 토큰 확인
          </Link>
        </div>
      )}
    </>
  );
}
