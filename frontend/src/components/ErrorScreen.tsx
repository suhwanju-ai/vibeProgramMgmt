import { Link, useLocation } from "react-router";

import { describeError } from "../api/errors";
import { buttonClass } from "./button-class";
import { MessageScreen } from "./MessageScreen";

interface ErrorScreenProps {
  error: unknown;
  /** 실패한 조회만 다시 부른다. */
  onRetry: () => void;
}

export function ErrorScreen({ error, onRetry }: ErrorScreenProps) {
  const { pathname } = useLocation();
  const { message, requestId } = describeError(error);

  return (
    <MessageScreen
      title="화면을 불러오지 못했습니다"
      description={
        <>
          <p>{message}</p>
          {requestId && (
            <p className="mt-2 text-caption">
              오류 번호 <span className="font-mono select-all">{requestId}</span>
            </p>
          )}
        </>
      }
      actions={
        <>
          <button type="button" className={buttonClass("primary")} onClick={onRetry}>
            다시 시도
          </button>
          {pathname !== "/" && (
            <Link to="/" className={buttonClass("secondary")}>
              홈으로
            </Link>
          )}
        </>
      }
    />
  );
}
