import { useState } from "react";

import { describeError, describeRetryTime } from "../api/errors";

/** 버튼이나 체크 상자 바로 아래의 오류. 초점은 옮기지 않는다. 새 오류마다 다른 `key`를 준다. */
export function InlineAlert({ error }: { error: unknown }) {
  // 다시 그려도 시각이 밀리지 않게 한 번만 계산한다.
  const [retryTime] = useState(() => describeRetryTime(error, new Date()));
  const { message, requestId } = describeError(error);
  return (
    <p role="alert" className="text-danger">
      {message}
      {retryTime && ` ${retryTime}`}
      {requestId && (
        <span className="block text-caption">
          오류 번호 <span className="font-mono select-all">{requestId}</span>
        </span>
      )}
    </p>
  );
}
