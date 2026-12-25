import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { createBrowserRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createQueryClient } from "../../api/query-client";
import { routes } from "../../routes";
import { errorResponse, member, stubApi } from "../../test-utils";
import { watchResetLink } from "./reset-link";

const REQUEST = "POST /api/auth/password-reset";
const CONFIRM = "POST /api/auth/password-reset/confirm";
const TOKEN = "q3V-secret_token";

const signedIn = () => Response.json(member);
const signedOut = () => errorResponse(401, "UNAUTHENTICATED");
const saved = () => new Response(null, { status: 204 });
const offline = () => Promise.reject<Response>(new TypeError("Failed to fetch"));

const heading = (name: string) => screen.findByRole("heading", { level: 1, name });
const emailInput = () => screen.getByLabelText("이메일");
const passwordInput = () => screen.getByLabelText("새 비밀번호");

let cleanUp: (() => void) | undefined;
afterEach(() => {
  cleanUp?.();
  window.history.replaceState(null, "", "/");
});

/** 주소를 직접 다루는 화면이므로 `main.tsx`처럼 브라우저 라우터와 StrictMode로 연다. */
function open(path: string) {
  window.history.replaceState(null, "", path);
  const stopWatching = watchResetLink();
  const queryClient = createQueryClient();
  const router = createBrowserRouter(routes);
  cleanUp = () => {
    stopWatching();
    router.dispose();
  };
  render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>,
  );
  return { queryClient, router };
}

async function openLinkAndSave(password = " new password ") {
  const app = open(`/reset-password#token=${TOKEN}`);
  await heading("새 비밀번호 정하기");
  await userEvent.type(passwordInput(), `${password}{Enter}`);
  return app;
}

describe("재설정 요청", () => {
  it("로그인 화면의 링크로 연다", async () => {
    stubApi();
    open("/login");
    await heading("로그인");

    await userEvent.click(screen.getByRole("link", { name: "비밀번호를 잊으셨나요?" }));

    expect(await heading("비밀번호 재설정")).toHaveFocus();
    expect(document.title).toBe("비밀번호 재설정 | 프로그램 포털");
    expect(
      screen.getByText("받은 링크가 있다면 링크를 다시 열어 주세요."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "로그인으로 돌아가기" })).toHaveAttribute(
      "href",
      "/login",
    );
  });

  it("메일로 보내면 안내하고, 다시 요청은 이메일을 남긴 채 보내지 않는다", async () => {
    const { calls } = stubApi({
      [REQUEST]: [
        () => Response.json({ delivery: "email", message: "메일 문구" }, { status: 202 }),
      ],
    });
    open("/reset-password");
    await heading("비밀번호 재설정");
    await userEvent.type(emailInput(), " user@example.com {Enter}");

    expect(await heading("메일을 확인해 주세요")).toHaveFocus();
    expect(screen.getByText("메일 문구")).toBeInTheDocument();
    expect(JSON.parse(String(calls[0]![1]?.body))).toEqual({ email: "user@example.com" });

    await userEvent.click(screen.getByRole("button", { name: "다시 요청" }));
    expect(await heading("비밀번호 재설정")).toHaveFocus();
    expect(emailInput()).toHaveValue("user@example.com");
    expect(calls).toHaveLength(1);
  });

  it("메일 서버가 없으면 관리자에게 직접 요청하라고 안내한다", async () => {
    stubApi({
      [REQUEST]: [
        () => Response.json({ delivery: "admin", message: "관리자 문구" }, { status: 202 }),
      ],
    });
    open("/reset-password");
    await heading("비밀번호 재설정");
    await userEvent.type(emailInput(), "user@example.com{Enter}");

    expect(await heading("관리자에게 요청해 주세요")).toHaveFocus();
    expect(screen.getByText("관리자 문구")).toBeInTheDocument();
    expect(screen.getByRole("main")).not.toHaveTextContent(/보냈습니다|접수/);
    expect(screen.queryByRole("button", { name: "다시 요청" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "로그인 화면으로" })).toBeInTheDocument();
  });

  it("입력 오류는 입력란에, 횟수 제한은 시각과 함께 알림에 보여 준다", async () => {
    const { calls } = stubApi({
      [REQUEST]: [
        () => errorResponse(422, "VALIDATION_ERROR", { email: "서버 문구" }),
        () => errorResponse(429, "RATE_LIMITED", {}, { "Retry-After": "600" }),
      ],
    });
    open("/reset-password");
    await heading("비밀번호 재설정");

    await userEvent.type(emailInput(), "user{Enter}");
    await waitFor(() =>
      expect(emailInput()).toHaveAccessibleDescription(
        "오류: 이메일 형식이 올바르지 않습니다.",
      ),
    );
    expect(calls).toHaveLength(0);

    await userEvent.type(emailInput(), "@example.com{Enter}");
    await waitFor(() =>
      expect(emailInput()).toHaveAccessibleDescription("오류: 서버 문구"),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await userEvent.type(emailInput(), "{Enter}");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/^RATE_LIMITED 문구 .+ 이후 다시 시도할 수 있습니다\.$/);
    expect(alert).toHaveFocus();
    expect(emailInput()).toHaveValue("user@example.com");
  });
});

describe("재설정 링크의 토큰", () => {
  it("로그인 상태를 확인하기 전에 주소에서 지우고 어디에도 남기지 않는다", async () => {
    const log = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level),
    );
    let respond!: (response: Response) => void;
    const { calls } = stubApi({
      "GET /api/me": [() => new Promise((resolve) => (respond = resolve))],
    });
    const { router, queryClient } = open(`/reset-password?a=1#token=${TOKEN}`);

    expect(window.location.href).toBe(`${window.location.origin}/reset-password?a=1`);
    respond(signedOut());
    await heading("새 비밀번호 정하기");

    expect(document.body).toHaveFocus();
    expect(JSON.stringify(router.state.location)).not.toContain(TOKEN);
    expect(JSON.stringify(window.history.state)).not.toContain(TOKEN);
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain(TOKEN);
    expect(document.documentElement.outerHTML).not.toContain(TOKEN);
    expect(
      JSON.stringify(queryClient.getQueryCache().getAll().map((query) => query.state)),
    ).not.toContain(TOKEN);
    expect(calls).toEqual([]);
    for (const spy of log) expect(JSON.stringify(spy.mock.calls)).not.toContain(TOKEN);
  });

  it("값이 비었으면 쓸 수 없는 링크이고, 다시 요청하면 요청 양식이다", async () => {
    stubApi();
    open("/reset-password#token=");

    await heading("이 링크는 쓸 수 없습니다");
    expect(window.location.href).not.toContain("#");
    await userEvent.click(screen.getByRole("button", { name: "다시 요청" }));
    expect(await heading("비밀번호 재설정")).toHaveFocus();
  });

  it("열린 탭에 새 링크를 붙여 넣으면 새 토큰과 빈 양식으로 바꾼다", async () => {
    const { calls } = stubApi({ [CONFIRM]: [saved] });
    const { router } = open("/reset-password");
    await heading("비밀번호 재설정");

    act(() => void (window.location.hash = "#token=first"));
    expect(await heading("새 비밀번호 정하기")).toHaveFocus();
    await userEvent.type(passwordInput(), "typed-before");

    act(() => void (window.location.hash = "#token=second"));
    await waitFor(() => expect(passwordInput()).toHaveValue(""));
    expect(window.location.href).not.toContain("token");
    expect(router.state.location.hash).toBe("");

    await userEvent.type(passwordInput(), "new-password{Enter}");
    await heading("로그인");
    expect(JSON.parse(String(calls[0]![1]?.body)).token).toBe("second");
  });

  it("화면을 떠났다 돌아오면 요청 양식이다", async () => {
    stubApi();
    const { router } = open(`/reset-password#token=${TOKEN}`);
    await heading("새 비밀번호 정하기");

    await act(() => router.navigate("/login"));
    await act(() => router.navigate("/reset-password"));

    await heading("비밀번호 재설정");
  });
});

describe("새 비밀번호 저장", () => {
  it("성공하면 세션과 캐시를 지우고 기록을 바꿔 로그인 화면에 알린다", async () => {
    const { calls } = stubApi({ "GET /api/me": [signedIn], [CONFIRM]: [saved] });
    const { queryClient, router } = open(`/reset-password#token=${TOKEN}`);
    await heading("새 비밀번호 정하기");
    queryClient.setQueryData(["programs"], ["비공개"]);

    // 로그인한 회원도 메뉴 없이 `홈` 링크만 있는 틀을 쓴다.
    const banner = within(screen.getByRole("banner"));
    expect(banner.getByRole("link", { name: "홈" })).toHaveAttribute("href", "/");
    expect(banner.queryByRole("link", { name: "로그인" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "로그아웃" })).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();

    await userEvent.type(passwordInput(), " new password {Enter}");

    expect(await heading("로그인")).toHaveFocus();
    expect(
      screen.getByText("비밀번호를 바꿨습니다. 새 비밀번호로 로그인해 주세요."),
    ).toBeInTheDocument();
    expect(calls.map(([path]) => path)).toEqual(["/api/auth/password-reset/confirm"]);
    expect(JSON.parse(String(calls[0]![1]?.body))).toEqual({
      token: TOKEN,
      password: " new password ",
    });
    expect(router.state.historyAction).toBe("REPLACE");
    expect(router.state.location).toMatchObject({ pathname: "/login", search: "" });
    expect(queryClient.getQueryData(["me"])).toBeNull();
    expect(queryClient.getQueryData(["programs"])).toBeUndefined();
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toEqual([]));
  });

  it.each([
    ["RESET_TOKEN_INVALID", () => errorResponse(400, "RESET_TOKEN_INVALID")],
    ["token 오류", () => errorResponse(422, "VALIDATION_ERROR", { token: "문구" })],
  ])("%s는 쓸 수 없는 링크로 안내한다", async (_, answer) => {
    stubApi({ [CONFIRM]: [answer] });
    await openLinkAndSave();

    expect(await heading("이 링크는 쓸 수 없습니다")).toHaveFocus();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "로그인 화면으로" })).toBeInTheDocument();
  });

  it("비밀번호 오류는 입력란에 보여 주고, 고치면 같은 토큰으로 다시 보낸다", async () => {
    const { calls } = stubApi({
      [CONFIRM]: [
        () => errorResponse(422, "VALIDATION_ERROR", { password: "서버 문구" }),
        saved,
      ],
    });
    await openLinkAndSave("short");
    await waitFor(() =>
      expect(passwordInput()).toHaveAccessibleDescription(
        /오류: 10자 이상 입력해 주세요\./,
      ),
    );
    expect(passwordInput()).toBeInvalid();
    expect(calls).toHaveLength(0);

    await userEvent.type(passwordInput(), "-longer{Enter}");
    await screen.findByText("오류: 서버 문구");
    await waitFor(() => expect(passwordInput()).toHaveFocus());

    await userEvent.type(passwordInput(), "!{Enter}");
    await heading("로그인");
    expect(calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { token: TOKEN, password: "short-longer" },
      { token: TOKEN, password: "short-longer!" },
    ]);
  });

  it.each([
    [
      "처리 대기",
      () => errorResponse(429, "RATE_LIMITED", {}, { "Retry-After": "5" }),
      /^RATE_LIMITED 문구 .+ 이후 다시 시도할 수 있습니다\.$/,
    ],
    ["연결 실패", offline, /^서버에 연결하지 못했습니다\./],
    ["5xx", () => errorResponse(500, "INTERNAL_ERROR"), /^INTERNAL_ERROR 문구오류 번호 req-1$/],
  ])("%s는 토큰과 입력을 유지해 다시 보낼 수 있다", async (_, answer, message) => {
    const { calls } = stubApi({ [CONFIRM]: [answer, saved] });
    await openLinkAndSave();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(message);
    expect(alert).toHaveFocus();
    expect(passwordInput()).toHaveValue(" new password ");

    await userEvent.click(screen.getByRole("button", { name: "비밀번호 저장" }));
    await heading("로그인");
    expect(calls[1]![1]?.body).toBe(calls[0]![1]?.body);
  });

  it("응답만 잃고 저장됐으면 로그인이 끝난 것을 알아내고 안내를 유지한다", async () => {
    let revoked = false;
    stubApi({
      "GET /api/me": [() => (revoked ? signedOut() : signedIn())],
      [CONFIRM]: [
        () => {
          revoked = true;
          return offline();
        },
        () => errorResponse(400, "RESET_TOKEN_INVALID"),
      ],
    });
    await openLinkAndSave();
    await screen.findByRole("alert");
    await screen.findByRole("link", { name: "로그인" });
    expect(passwordInput()).toHaveValue(" new password ");

    await userEvent.click(screen.getByRole("button", { name: "비밀번호 저장" }));
    await heading("이 링크는 쓸 수 없습니다");
    await userEvent.click(screen.getByRole("link", { name: "로그인 화면으로" }));
    await heading("로그인");
  });

  it("로그인 상태를 확인하지 못했어도 저장할 수 있고 실패해도 입력을 잃지 않는다", async () => {
    stubApi({ "GET /api/me": [offline], [CONFIRM]: [offline, saved] });
    open(`/reset-password#token=${TOKEN}`);
    await screen.findByRole("heading", { name: "새 비밀번호 정하기" }, { timeout: 3000 });
    await userEvent.type(passwordInput(), "new-password{Enter}");

    await screen.findByRole("alert");
    expect(passwordInput()).toHaveValue("new-password");
    await userEvent.click(screen.getByRole("button", { name: "비밀번호 저장" }));

    await heading("로그인");
  });
});
