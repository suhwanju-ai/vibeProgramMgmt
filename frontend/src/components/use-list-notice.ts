import { useRef, useState } from "react";

import type { Notice } from "./StatusNotice";

/**
 * 목록 위에 두는 결과 알림. `scope`는 쪽을 뺀 조건이며, 뒤로 가기로 조건이 바뀌어도 사라진다.
 * `ref`는 `NoticeRegion`에 준다.
 */
export function useListNotice(scope: string, initial?: Notice) {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(initial && { scope, notice: initial });
  // 감추기만 하면 '앞으로' 가기로 그 조건에 돌아올 때 지난 알림이 다시 나온다. 버린다.
  if (shown && shown.scope !== scope) setShown(undefined);
  return {
    ref,
    notice: shown?.scope === scope ? shown.notice : undefined,
    show: (notice: Notice) => setShown({ scope, notice }),
    clear: () => setShown(undefined),
    focus: () => {
      ref.current?.focus({ preventScroll: true });
      ref.current?.scrollIntoView({ block: "nearest" });
    },
  };
}
