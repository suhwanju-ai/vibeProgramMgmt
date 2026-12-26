import { useState } from "react";

import { describeError, describeRetryTime } from "../api/errors";
import { buttonClass } from "./button-class";

interface RegionErrorProps {
  error: unknown;
  onRetry: () => void;
}

/** 화면 일부만 불러오지 못했을 때 그 자리에 둔다. 다시 실패하면 다른 `key`를 줘 다시 읽히게 한다. */
export function RegionError({ error, onRetry }: RegionErrorProps) {
  // 다시 그려도 시각이 밀리지 않게 한 번만 계산한다.
  const [retryTime] = useState(() => describeRetryTime(error, new Date()));
  const { message, requestId } = describeError(error);
  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-4 rounded-panel border border-danger bg-danger-bg p-4 md:p-6"
    >
      <div className="text-danger">
        <p>
          {message}
          {retryTime && ` ${retryTime}`}
        </p>
        {requestId && (
          <p className="mt-2 text-caption">
            오류 번호 <span className="font-mono select-all">{requestId}</span>
          </p>
        )}
      </div>
      <button type="button" className={buttonClass("secondary")} onClick={onRetry}>
        다시 시도
      </button>
    </div>
  );
}
