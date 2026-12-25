import { type ReactNode, useEffect, useRef, useState } from "react";

import { describeError, describeRetryTime } from "../api/errors";

interface FormAlertProps {
  error: unknown;
  /** 화면에서 덧붙이는 설명 */
  children?: ReactNode;
}

/** 양식 맨 위의 오류 알림. 나타나면 초점을 받는다. 새 오류마다 다른 `key`를 준다. */
export function FormAlert({ error, children }: FormAlertProps) {
  const ref = useRef<HTMLDivElement>(null);
  // 다시 그려도 시각이 밀리지 않게 한 번만 계산한다.
  const [retryTime] = useState(() => describeRetryTime(error, new Date()));
  const { message, requestId } = describeError(error);

  useEffect(() => ref.current?.focus(), []);

  return (
    <div
      ref={ref}
      role="alert"
      tabIndex={-1}
      className="rounded-control border border-danger bg-danger-bg p-4 text-danger"
    >
      <p>
        {message}
        {retryTime && ` ${retryTime}`}
      </p>
      {children}
      {requestId && (
        <p className="mt-2 text-caption">
          오류 번호 <span className="font-mono select-all">{requestId}</span>
        </p>
      )}
    </div>
  );
}
