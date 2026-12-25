import { describe, expect, it, vi } from "vitest";

import { api } from "./client";
import { ApiError, describeError, describeRetryTime } from "./errors";

function stubFetch(result: Response | Error | DOMException) {
  const mock = vi.fn<typeof fetch>(() =>
    result instanceof Response ? Promise.resolve(result) : Promise.reject(result),
  );
  vi.stubGlobal("fetch", mock);
  return mock;
}

async function catchApiError(promise: Promise<unknown>): Promise<ApiError> {
  const error: unknown = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof ApiError)) throw new Error("ApiError가 아닙니다.");
  return error;
}

function envelope(code: string, message = "문구", fields = {}) {
  return { error: { code, message, fields, request_id: "req-1" } };
}

describe("api", () => {
  it("본문을 JSON으로 보내고 응답을 돌려준다", async () => {
    const fetchMock = stubFetch(Response.json({ status: "ok" }));

    await expect(api.post("/api/example", { name: "홍길동" })).resolves.toEqual({
      status: "ok",
    });

    const [path, init] = fetchMock.mock.calls[0]!;
    expect(path).toBe("/api/example");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe('{"name":"홍길동"}');
    expect(new Headers(init?.headers).get("Content-Type")).toBe("application/json");
  });

  it("본문이 없으면 Content-Type을 보내지 않고 204는 undefined다", async () => {
    const fetchMock = stubFetch(new Response(null, { status: 204 }));

    await expect(api.post("/api/auth/logout")).resolves.toBeUndefined();

    const init = fetchMock.mock.calls[0]![1];
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).has("Content-Type")).toBe(false);
  });

  it("계약의 오류 형식을 ApiError로 바꾼다", async () => {
    stubFetch(
      Response.json(
        envelope("VALIDATION_ERROR", "입력한 내용을 확인해 주세요.", {
          email: "이메일 형식이 올바르지 않습니다.",
        }),
        { status: 422 },
      ),
    );

    const error = await catchApiError(api.get("/api/example"));

    expect(error).toMatchObject({
      status: 422,
      code: "VALIDATION_ERROR",
      message: "입력한 내용을 확인해 주세요.",
      fields: { email: "이메일 형식이 올바르지 않습니다." },
      requestId: "req-1",
      retryAfterSeconds: undefined,
    });
  });

  it("Retry-After를 초로 읽는다", async () => {
    stubFetch(
      Response.json(envelope("RATE_LIMITED"), {
        status: 429,
        headers: { "Retry-After": "90" },
      }),
    );

    expect((await catchApiError(api.get("/api/example"))).retryAfterSeconds).toBe(90);
  });

  it.each([
    ["프록시 오류", new Response("<h1>Bad Gateway</h1>", { status: 502 }), 502],
    ["형식이 다른 JSON 오류", Response.json({ detail: "x" }, { status: 500 }), 500],
    ["성공인데 HTML", new Response("<!doctype html>", { status: 200 }), 200],
  ])("%s는 INVALID_RESPONSE다", async (_name, response, status) => {
    stubFetch(response);

    expect(await catchApiError(api.get("/api/example"))).toMatchObject({
      code: "INVALID_RESPONSE",
      status,
      message: "일시적인 오류입니다. 잠시 뒤 다시 시도해 주세요.",
    });
  });

  it("연결 실패는 NETWORK_ERROR다", async () => {
    stubFetch(new TypeError("Failed to fetch"));

    expect(await catchApiError(api.get("/api/example"))).toMatchObject({
      code: "NETWORK_ERROR",
      status: 0,
    });
  });

  it("취소는 연결 실패로 바꾸지 않는다", async () => {
    const reason = new DOMException("취소", "AbortError");
    stubFetch(reason);

    await expect(api.get("/api/example", AbortSignal.abort(reason))).rejects.toBe(reason);
  });
});

describe("describeError", () => {
  function apiError(code: string) {
    return new ApiError({ status: 400, code, message: "서버 문구", requestId: "req-1" });
  }

  it("서버 오류와 모르는 코드에는 오류 번호를 붙인다", () => {
    const expected = { message: "서버 문구", requestId: "req-1" };
    expect(describeError(apiError("INTERNAL_ERROR"))).toEqual(expected);
    expect(describeError(apiError("SOMETHING_NEW"))).toEqual(expected);
  });

  it("흔한 오류에는 오류 번호를 붙이지 않는다", () => {
    expect(describeError(apiError("FORBIDDEN"))).toEqual({ message: "서버 문구" });
  });

  it("ORIGIN_MISMATCH는 화면 문구를 쓴다", () => {
    expect(describeError(apiError("ORIGIN_MISMATCH")).message).toContain("원래 주소로 접속");
  });

  it("API 오류가 아니면 내용을 숨긴다", () => {
    expect(describeError(new Error("x is undefined")).message).not.toContain("undefined");
  });
});

describe("describeRetryTime", () => {
  function rateLimited(retryAfterSeconds?: number) {
    return new ApiError({
      status: 429,
      code: "RATE_LIMITED",
      message: "문구",
      retryAfterSeconds,
    });
  }

  it("분 단위로 올린 한국 시각을 쓴다", () => {
    const now = new Date("2026-12-25T06:10:10Z");
    expect(describeRetryTime(rateLimited(540), now)).toBe(
      "오후 3:20 이후 다시 시도할 수 있습니다.",
    );
  });

  it("한국 날짜가 바뀌면 내일을 붙인다", () => {
    const now = new Date("2026-12-25T14:50:00Z");
    expect(describeRetryTime(rateLimited(900), now)).toBe(
      "내일 오전 12:05 이후 다시 시도할 수 있습니다.",
    );
  });

  it("헤더가 없거나 다른 오류면 붙이지 않는다", () => {
    expect(describeRetryTime(rateLimited(), new Date())).toBeUndefined();
    expect(describeRetryTime(new Error(), new Date())).toBeUndefined();
  });
});
