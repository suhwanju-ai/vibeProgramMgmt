import { act, renderHook } from "@testing-library/react";
import { expect, test } from "vitest";

import { useListNotice } from "./use-list-notice";

test("조건이 바뀌면 알림을 버리고, 같은 조건으로 돌아와도 다시 보이지 않는다", () => {
  const { result, rerender } = renderHook((scope: string) => useListNotice(scope), {
    initialProps: "?status=pending",
  });
  act(() => result.current.show({ tone: "success", message: "가입을 승인했습니다" }));
  expect(result.current.notice).toBeDefined();

  rerender("");
  expect(result.current.notice).toBeUndefined();
  rerender("?status=pending");
  expect(result.current.notice).toBeUndefined();
});
