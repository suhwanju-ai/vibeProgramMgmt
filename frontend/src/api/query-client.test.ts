import { expect, it } from "vitest";

import { ApiError, networkError } from "./errors";
import { shouldRetryQuery } from "./query-client";

function apiError(status: number) {
  return new ApiError({ status, code: "X", message: "" });
}

it("연결 실패와 5xx만 한 번 다시 시도한다", () => {
  expect(shouldRetryQuery(0, networkError(undefined))).toBe(true);
  expect(shouldRetryQuery(0, apiError(503))).toBe(true);
  expect(shouldRetryQuery(1, apiError(503))).toBe(false);
  expect(shouldRetryQuery(0, apiError(401))).toBe(false);
  expect(shouldRetryQuery(0, new Error("코드 오류"))).toBe(false);
});
