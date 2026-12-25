import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { errorResponse, member, renderApp, stubApi } from "../../test-utils";
import { githubTokenSchema } from "./github-token";

const PUT = "PUT /api/me/github-token";
const DELETE = "DELETE /api/me/github-token";
const TOKEN = "github_pat_0123456789_a1B2";

const saved = { registered: true, last4: "a1B2", updated_at: "2026-12-25T10:00:00.000Z" };
const withoutToken = () => Response.json(member);
const withToken = () => Response.json({ ...member, github_token: saved });
const signedOut = () => errorResponse(401, "UNAUTHENTICATED");
const offline = () => Promise.reject<Response>(new TypeError("Failed to fetch"));

const STATUS = "등록됨 · 끝 4자리 a1B2 · 2026년 12월 25일 오후 7:00 저장";
const input = () => screen.getByLabelText(/^(GitHub 토큰|새 토큰으로 교체)$/, { selector: "input" });
const button = (name: string) => screen.getByRole("button", { name });
const panel = () => screen.getByRole("region", { name: "GitHub 토큰" });

async function open() {
  const app = renderApp("/my/settings");
  await screen.findByRole("heading", { level: 1, name: "내 설정" });
  return app;
}

async function openDialog() {
  const app = await open();
  await userEvent.click(button("토큰 삭제"));
  const dialog = await screen.findByRole("dialog", { name: "토큰을 삭제할까요?" });
  return { ...app, dialog, confirm: within(dialog).getByRole("button", { name: "토큰 삭제" }) };
}

it("토큰 형식은 계약과 같게 검사한다", () => {
  const message = (token: string) =>
    githubTokenSchema.safeParse({ token }).error?.issues.map((issue) => issue.message);
  const wrong = ["토큰 형식이 올바르지 않습니다. 공백 없이 전체를 붙여 넣어 주세요."];

  expect(message("  ")).toEqual(["토큰을 입력해 주세요."]);
  expect(message("a".repeat(19))).toEqual(wrong);
  expect(message("a".repeat(20))).toBeUndefined();
  expect(message("a".repeat(512))).toBeUndefined();
  expect(message("a".repeat(513))).toEqual(wrong);
  expect(message(`${"a".repeat(20)} b`)).toEqual(wrong);
  expect(message("가".repeat(20))).toEqual(wrong);
});

describe("화면", () => {
  it("토큰이 없으면 만드는 법을 펼치고 계정 정보를 보여 준다", async () => {
    stubApi({ "GET /api/me": [withoutToken] });
    await open();

    expect(document.title).toBe("내 설정 | 프로그램 포털");
    expect(screen.getByText("등록된 토큰이 없습니다.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "토큰 삭제" })).not.toBeInTheDocument();
    expect(input()).toHaveAttribute("type", "password");
    expect(input()).toHaveAttribute("autocomplete", "off");
    expect(input()).toHaveAttribute("spellcheck", "false");
    expect(input()).toHaveAccessibleDescription("등록하면 다시 볼 수 없습니다.");
    expect(document.querySelector("details")).toHaveAttribute("open");
    const link = screen.getByRole("link", { name: "GitHub 토큰 만들기(새 탭)" });
    expect(link).toHaveAttribute("rel", "noopener noreferrer");

    const account = within(screen.getByRole("region", { name: "계정 정보" }));
    expect(account.getAllByRole("definition").map((item) => item.textContent)).toEqual([
      "홍길동",
      "user@example.com",
      "회원",
      "2026년 12월 25일",
    ]);
    for (const current of screen.getAllByRole("link", { name: "내 설정" })) {
      expect(current).toHaveAttribute("aria-current", "page");
    }
  });

  it("토큰이 있으면 상태를 보여 주고 만드는 법을 접는다", async () => {
    stubApi({ "GET /api/me": [withToken] });
    await open();

    expect(panel()).toHaveTextContent(STATUS);
    expect(panel()).not.toHaveTextContent("연결됨");
    expect(input()).toHaveValue("");
    expect(button("토큰 교체")).toBeInTheDocument();
    expect(document.querySelector("details")).not.toHaveAttribute("open");
  });

  it("방문자는 로그인 화면으로 보낸다", async () => {
    stubApi();
    const { router } = renderApp("/my/settings");

    await screen.findByRole("heading", { level: 1, name: "로그인" });
    expect(router.state.location.search).toBe("?next=%2Fmy%2Fsettings");
  });
});

describe("등록과 교체", () => {
  it("저장하면 상태를 바꾸고 토큰을 어디에도 남기지 않는다", async () => {
    const log = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level),
    );
    const { calls, counts } = stubApi({
      "GET /api/me": [withoutToken],
      [PUT]: [() => Response.json(saved)],
    });
    const { queryClient, router } = await open();
    await userEvent.click(button("토큰 표시"));
    await userEvent.type(input(), ` ${TOKEN} `);

    await userEvent.click(button("토큰 등록"));

    expect(await screen.findByText("토큰을 등록했습니다.")).toBeInTheDocument();
    expect(panel()).toHaveTextContent(STATUS);
    expect(button("토큰 교체")).toHaveFocus();
    expect(JSON.parse(String(calls[0]![1]?.body))).toEqual({ token: TOKEN });
    // 처음 열 때와 보내기 직전에 한 번씩
    expect(counts["GET /api/me"]).toBe(2);

    expect(input()).toHaveValue("");
    // 화면을 떠나지 않아도 요청 기록에 토큰이 없어야 한다.
    const kept = [
      queryClient.getQueryCache().getAll().map((query) => query.state),
      queryClient.getMutationCache().getAll().map((mutation) => mutation.state),
      router.state.location,
      window.history.state,
      { ...localStorage },
      { ...sessionStorage },
      log.map((spy) => spy.mock.calls),
    ];
    expect(JSON.stringify(kept)).not.toContain(TOKEN);
    expect(document.documentElement.outerHTML).not.toContain(TOKEN);
  });

  it("교체하면 새 끝 4자리와 교체 알림을 보여 준다", async () => {
    stubApi({
      "GET /api/me": [withToken],
      [PUT]: [() => Response.json({ ...saved, last4: "zZ99" })],
    });
    await open();

    await userEvent.type(input(), `${TOKEN}{Enter}`);

    expect(await screen.findByText("토큰을 교체했습니다.")).toBeInTheDocument();
    expect(panel()).toHaveTextContent("끝 4자리 zZ99");
  });

  it("보내는 동안 다시 보내지 않는다", async () => {
    let respond!: (response: Response) => void;
    const { calls } = stubApi({
      "GET /api/me": [withoutToken],
      [PUT]: [() => new Promise((resolve) => (respond = resolve))],
    });
    await open();
    await userEvent.type(input(), `${TOKEN}{Enter}`);

    const pending = await screen.findByRole("button", { name: "토큰 등록 중…" });
    expect(pending).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(pending);
    expect(calls).toHaveLength(1);

    respond(Response.json(saved));
    await screen.findByText("토큰을 등록했습니다.");
  });

  it("입력 오류는 입력란에 보여 주고 값을 유지한다", async () => {
    const { calls } = stubApi({
      "GET /api/me": [withoutToken],
      [PUT]: [() => errorResponse(422, "VALIDATION_ERROR", { token: "서버 문구" })],
    });
    await open();

    await userEvent.click(button("토큰 등록"));
    await waitFor(() =>
      expect(input()).toHaveAccessibleDescription(/오류: 토큰을 입력해 주세요\./),
    );
    expect(input()).toHaveFocus();
    expect(calls).toHaveLength(0);

    await userEvent.type(input(), `${TOKEN}{Enter}`);
    await waitFor(() => expect(input()).toHaveAccessibleDescription(/오류: 서버 문구/));
    expect(input()).toHaveValue(TOKEN);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("연결에 실패하면 입력을 유지하고 등록 상태를 다시 확인한다", async () => {
    stubApi({ "GET /api/me": [withoutToken, withoutToken, withToken], [PUT]: [offline] });
    await open();
    await userEvent.type(input(), `${TOKEN}{Enter}`);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/^서버에 연결하지 못했습니다\./);
    expect(alert).toHaveFocus();
    await waitFor(() => expect(panel()).toHaveTextContent(STATUS));
    expect(input()).toHaveValue(TOKEN);
  });

  it("로그인이 끝났으면 입력하던 토큰을 버리고 로그인 화면으로 옮긴다", async () => {
    stubApi({ "GET /api/me": [withoutToken], [PUT]: [signedOut] });
    const { router, queryClient } = await open();
    await userEvent.type(input(), `${TOKEN}{Enter}`);

    await screen.findByText("로그인이 끝났습니다. 다시 로그인해 주세요.");
    expect(router.state.location.search).toBe("?next=%2Fmy%2Fsettings");
    expect(
      JSON.stringify(queryClient.getMutationCache().getAll().map(({ state }) => state)),
    ).not.toContain(TOKEN);
  });

  it("저장이 끝나기 전에 시작한 조회가 새 상태를 덮어쓰지 않는다", async () => {
    let respond!: (response: Response) => void;
    stubApi({
      "GET /api/me": [
        withoutToken,
        () => new Promise((resolve) => (respond = resolve)),
        withoutToken,
      ],
      [PUT]: [() => Response.json(saved)],
    });
    const { queryClient } = await open();
    void queryClient.refetchQueries({ queryKey: ["me"] });
    await waitFor(() => expect(respond).toBeDefined());

    await userEvent.type(input(), `${TOKEN}{Enter}`);
    await screen.findByText("토큰을 등록했습니다.");
    await act(async () => respond(withoutToken()));

    expect(panel()).toHaveTextContent(STATUS);
  });
});

describe("삭제", () => {
  it("확인한 뒤 삭제하고 패널 제목으로 초점을 옮긴다", async () => {
    const { calls } = stubApi({
      "GET /api/me": [withToken],
      [DELETE]: [() => new Response(null, { status: 204 })],
    });
    const { dialog, confirm } = await openDialog();
    expect(dialog).toHaveAccessibleDescription(/GitHub에 있는 토큰은 그대로 남으니/);
    expect(within(dialog).getByRole("button", { name: "취소" })).toHaveFocus();
    expect(calls).toHaveLength(0);

    await userEvent.click(confirm);

    expect(await screen.findByText("토큰을 삭제했습니다.")).toBeInTheDocument();
    expect(screen.getByText("등록된 토큰이 없습니다.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "GitHub 토큰" })).toHaveFocus();
    expect(calls.map(([path, init]) => [init?.method, path])).toEqual([
      ["DELETE", "/api/me/github-token"],
    ]);
  });

  it.each(["취소", "Esc"])("%s는 삭제하지 않고 버튼으로 초점을 돌린다", async (way) => {
    const { calls } = stubApi({ "GET /api/me": [withToken] });
    const { dialog } = await openDialog();

    if (way === "Esc") await userEvent.keyboard("{Escape}");
    else await userEvent.click(within(dialog).getByRole("button", { name: "취소" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(button("토큰 삭제")).toHaveFocus();
    expect(calls).toHaveLength(0);
  });

  it("삭제하는 동안 닫히지 않고, 실패하면 대화 상자 안에 알린다", async () => {
    let respond!: (response: Response) => void;
    const { calls } = stubApi({
      "GET /api/me": [withToken],
      [DELETE]: [() => new Promise((resolve) => (respond = resolve))],
    });
    const { dialog, confirm } = await openDialog();
    await userEvent.click(confirm);
    await waitFor(() => expect(confirm).toHaveTextContent("토큰 삭제 중…"));

    await userEvent.keyboard("{Escape}");
    await userEvent.click(within(dialog).getByRole("button", { name: "취소" }));
    await userEvent.click(confirm);
    expect(dialog).toBeInTheDocument();
    expect(calls).toHaveLength(1);

    respond(errorResponse(500, "INTERNAL_ERROR"));
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("오류 번호 req-1");
    expect(alert).toHaveFocus();
    expect(panel()).toHaveTextContent(STATUS);
  });

  it("응답만 잃고 삭제됐으면 대화 상자를 닫고 상태를 맞춘다", async () => {
    stubApi({ "GET /api/me": [withToken, withToken, withoutToken], [DELETE]: [offline] });
    const { confirm } = await openDialog();

    await userEvent.click(confirm);

    await screen.findByText("등록된 토큰이 없습니다.");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "GitHub 토큰" })).toHaveFocus();
  });
});

describe("다른 창에서 로그인한 사람이 바뀌었으면", () => {
  const other = () =>
    Response.json({
      ...member,
      id: "0193f5a0-2222-7000-8000-000000000002",
      name: "김영희",
      github_token: { ...saved, last4: "yY22" },
    });

  it("토큰을 보내지 않고 입력을 비운 뒤 지금 로그인한 사람을 보여 준다", async () => {
    const { calls } = stubApi({ "GET /api/me": [withoutToken, other] });
    await open();
    await userEvent.type(input(), `${TOKEN}{Enter}`);

    expect((await screen.findAllByText("김영희")).length).toBeGreaterThan(0);
    expect(screen.queryByText("홍길동")).not.toBeInTheDocument();
    expect(panel()).toHaveTextContent("끝 4자리 yY22");
    expect(input()).toHaveValue("");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it("삭제하지 않고 대화 상자를 닫은 뒤 지금 로그인한 사람을 보여 준다", async () => {
    const { calls } = stubApi({ "GET /api/me": [withToken, other] });
    const { confirm } = await openDialog();
    await userEvent.click(confirm);

    expect((await screen.findAllByText("김영희")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(panel()).toHaveTextContent("끝 4자리 yY22");
    expect(calls).toEqual([]);
  });

  it("로그아웃했으면 보내지 않고 로그인 화면으로 옮긴다", async () => {
    const { calls } = stubApi({ "GET /api/me": [withoutToken, signedOut] });
    await open();
    await userEvent.type(input(), `${TOKEN}{Enter}`);

    await screen.findByText("로그인이 끝났습니다. 다시 로그인해 주세요.");
    expect(calls).toEqual([]);
  });

  it("누구인지 확인하지 못하면 보내지 않고 입력을 유지한다", async () => {
    const { calls } = stubApi({ "GET /api/me": [withoutToken, offline] });
    await open();
    await userEvent.type(input(), `${TOKEN}{Enter}`);

    expect(await screen.findByRole("alert")).toHaveTextContent(/^서버에 연결하지 못했습니다/);
    expect(input()).toHaveValue(TOKEN);
    expect(calls).toEqual([]);
  });
});

describe("회원 홈", () => {
  it("토큰이 없으면 등록하러 가고, 내 설정의 h1로 초점이 간다", async () => {
    stubApi({ "GET /api/me": [withoutToken] });
    renderApp("/");
    await screen.findByRole("region", { name: "GitHub 토큰을 미리 등록할 수 있습니다" });

    await userEvent.click(screen.getByRole("link", { name: "토큰 등록하기" }));

    const title = await screen.findByRole("heading", { level: 1, name: "내 설정" });
    expect(title).toHaveFocus();
  });

  it("토큰이 있으면 끝 4자리와 관리 링크를 보여 준다", async () => {
    stubApi({ "GET /api/me": [withToken] });
    renderApp("/");

    const summary = await screen.findByRole("region", {
      name: "GitHub 토큰이 등록되어 있습니다",
    });
    expect(summary).toHaveTextContent("끝 4자리 a1B2");
    expect(within(summary).getByRole("link", { name: "내 설정에서 관리" })).toHaveAttribute(
      "href",
      "/my/settings",
    );
  });
});
