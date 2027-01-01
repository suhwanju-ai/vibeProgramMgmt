import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  errorResponse,
  member,
  preloadPages,
  renderApp,
  stubApi,
  stubWidth,
} from "../../test-utils";
import type { Me } from "../auth/session";
import { describeFailure, findQuestionProblem } from "./help";

beforeAll(() => preloadPages());
afterEach(() => vi.useRealTimers());

const ASK = "POST /api/help";
const admin: Me = {
  ...member,
  id: "0193f5a0-1111-7000-8000-000000000009",
  role: "admin",
  imports: { remaining_today: null, daily_limit: null },
};
const signedIn = (me: Me = member) => [() => Response.json(me)];

const answered = (answer: string, truncated = false) => () =>
  Response.json({ status: "answered", answer, truncated, error_code: null, message: null });
const failed = (error_code: string, message = `${error_code} 문구`) => () =>
  Response.json({ status: "failed", answer: null, truncated: false, error_code, message });

/** 시험이 정한 때에 오는 답 */
function later() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { answer: () => promise, resolve: (make: () => Response) => act(async () => resolve(make())) };
}

const helpButton = () => screen.getByRole("button", { name: /^AI 도움말/ });
const panel = () => screen.getByRole("dialog", { name: "AI 도움말" });
const question = () => within(panel()).getByRole("textbox", { name: "질문" });
const log = () => within(panel()).getByRole("log", { name: "대화" });
const inPanel = (name: string) => within(panel()).getByRole("button", { name });

async function open(
  answers: Parameters<typeof stubApi>[0] = {},
  { me = member, path = "/" }: { me?: Me; path?: string } = {},
) {
  const api = stubApi({ "GET /api/me": signedIn(me), ...answers });
  const app = renderApp(path);
  await userEvent.click(await screen.findByRole("button", { name: "AI 도움말" }));
  return { ...api, ...app };
}
async function ask(text: string) {
  await userEvent.type(question(), text);
  await userEvent.click(inPanel("질문 보내기"));
}
const sentBodies = (calls: [string, RequestInit | undefined][]) =>
  calls
    .filter(([path]) => path === "/api/help")
    .map(([, init]) => JSON.parse(init!.body as string));

describe("입력 규칙", () => {
  it("보이는 글자가 없거나 1,000자를 넘으면 보낼 수 없다", () => {
    expect(findQuestionProblem(" \n\u200b\u3164")).toBe("질문을 입력해 주세요.");
    expect(findQuestionProblem("가".repeat(1000))).toBeUndefined();
    expect(findQuestionProblem("가".repeat(1001))).toBe("질문은 1,000자까지 입력할 수 있습니다.");
    expect(findQuestionProblem("\u1112\u1161\u11ab".repeat(1000))).toBeUndefined();
  });

  it("서버의 실패는 관리자에게만 설정 화면을 알린다", () => {
    for (const code of [
      "MODELDOCK_NOT_CONFIGURED",
      "MODELDOCK_AUTH",
      "MODELDOCK_NOT_FOUND",
      "MODELDOCK_REJECTED",
      "MODELDOCK_UNAVAILABLE",
    ]) {
      expect(describeFailure({ code, message: "문구" }, "admin").linksToIntegrations).toBe(true);
      const view = describeFailure({ code, message: "문구" }, "member");
      expect(view.message).toBe("문구");
      expect(view.linksToIntegrations).toBeUndefined();
    }
    for (const code of ["MODELDOCK_TIMEOUT", "MODELDOCK_BAD_OUTPUT"]) {
      expect(describeFailure({ code, message: "문구" }, "admin")).toEqual({
        message: "문구",
        tone: "danger",
      });
    }
  });
});

describe("버튼", () => {
  it("방문자와 재설정 화면에는 없다", async () => {
    stubApi();
    const { router } = renderApp("/");
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("button", { name: /AI 도움말/ })).not.toBeInTheDocument();
    await act(() => router.navigate("/reset-password"));
    expect(screen.queryByRole("button", { name: /AI 도움말/ })).not.toBeInTheDocument();
  });

  it("넓은 화면에서는 입력란에, 좁은 화면에서는 제목에 초점을 둔다", async () => {
    await open();
    expect(helpButton()).toHaveAttribute("aria-haspopup", "dialog");
    expect(question()).toHaveFocus();
    helpButton().focus();
    await userEvent.click(helpButton());
    expect(question()).toHaveFocus();
  });

  it("좁은 화면에서는 모달로 열고 제목에 초점을 둔다", async () => {
    stubWidth(false);
    const showModal = vi.spyOn(HTMLDialogElement.prototype, "showModal");
    await open();
    expect(showModal).toHaveBeenCalledOnce();
    expect(within(panel()).getByRole("heading", { name: "AI 도움말" })).toHaveFocus();
    expect(panel()).not.toHaveTextContent("Enter로 보내기");
  });
});

describe("질문", () => {
  it("답을 대화에 더하고, 끝난 질문 3개까지만 함께 보낸다", async () => {
    const { calls } = await open({ [ASK]: [1, 2, 3, 4, 5].map((n) => answered(`답 ${n}`)) });
    for (const n of [1, 2, 3, 4, 5]) {
      await ask(`  질문 ${n}  `);
      await within(log()).findByText(`답 ${n}`);
      expect(question()).toHaveValue("");
    }
    const bodies = sentBodies(calls);
    expect(bodies[0]).toEqual({ question: "질문 1", history: [] });
    expect(bodies[4]).toEqual({
      question: "질문 5",
      history: [2, 3, 4].map((n) => ({ question: `질문 ${n}`, answer: `답 ${n}` })),
    });
  });

  it("답의 HTML, 이미지, 위험한 링크를 없애고 질문은 글자 그대로 보여 준다", async () => {
    await open({
      [ASK]: [
        answered(
          "# 제목\n\n**굵게** <script>alert(1)</script>\n\n![그림](https://a.example/a.png) [나쁨](javascript:alert(1)) [좋음](https://a.example/)",
        ),
      ],
    });
    await ask("**별표**");
    expect(await within(log()).findByText("굵게")).toBeInTheDocument();
    expect(within(log()).getByText("**별표**")).toBeInTheDocument();
    expect(within(log()).getByRole("heading", { level: 4, name: "제목" })).toBeInTheDocument();
    expect(log().querySelector("script, img")).toBeNull();
    const links = within(log()).getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute("target", "_blank");
  });

  it("끊긴 답과 보여 줄 것이 없는 답을 알린다", async () => {
    await open({ [ASK]: [answered("앞부분", true), answered("<b></b>")] });
    await ask("하나");
    expect(await within(log()).findByText(/답이 길어 중간에 끊겼습니다/)).toBeInTheDocument();
    await ask("둘");
    expect(
      await within(log()).findByText("보여 줄 수 있는 답이 없습니다. 다시 물어보세요."),
    ).toBeInTheDocument();
  });

  it("보낼 수 없는 글은 보내지 않고 까닭과 초점을 입력란에 준다", async () => {
    const { calls } = await open();
    await userEvent.click(inPanel("질문 보내기"));
    expect(question()).toHaveFocus();
    expect(question()).toBeInvalid();
    expect(question()).toHaveAccessibleDescription(/질문을 입력해 주세요/);
    expect(question()).toHaveAccessibleDescription(/비밀번호와 토큰은 적지 마세요/);
    await userEvent.type(question(), "가");
    expect(question()).toBeValid();
    expect(sentBodies(calls)).toHaveLength(0);
  });

  it("넓은 화면에서는 Enter로 보내고, 조합 중이거나 Shift를 누르면 보내지 않는다", async () => {
    const { calls } = await open({ [ASK]: [answered("답")] });
    await userEvent.type(question(), "첫 줄{Shift>}{Enter}{/Shift}둘째 줄");
    fireEvent.keyDown(question(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(question(), { key: "Enter", keyCode: 229 });
    expect(sentBodies(calls)).toHaveLength(0);
    await userEvent.keyboard("{Enter}");
    await within(log()).findByText("답");
    expect(sentBodies(calls)[0].question).toBe("첫 줄\n둘째 줄");
  });

  it("좁은 화면의 Enter는 줄바꿈이다", async () => {
    stubWidth(false);
    const { calls } = await open();
    await userEvent.type(question(), "첫 줄{Enter}둘째 줄");
    expect(question()).toHaveValue("첫 줄\n둘째 줄");
    expect(sentBodies(calls)).toHaveLength(0);
  });
});

describe("예시", () => {
  it("관리자 예시는 관리자에게만 있다", async () => {
    await open();
    expect(within(log()).getAllByRole("button")).toHaveLength(4);
    expect(panel()).not.toHaveTextContent("백업");
  });

  it("누르면 바로 보내고, 쓰던 글과 초점을 잃지 않는다", async () => {
    const reply = later();
    const { calls } = await open({ [ASK]: [reply.answer] }, { me: admin });
    expect(within(log()).getAllByRole("button")).toHaveLength(6);
    await userEvent.type(question(), "쓰던 글");
    await userEvent.click(inPanel("백업은 어떻게 하나요?"));
    expect(inPanel("백업은 어떻게 하나요?")).toHaveFocus();
    expect(inPanel("백업은 어떻게 하나요?")).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(inPanel("프로그램은 어떻게 등록하나요?"));
    await reply.resolve(answered("답"));
    expect(question()).toHaveValue("쓰던 글");
    expect(log()).toHaveFocus();
    expect(sentBodies(calls).map(({ question }) => question)).toEqual(["백업은 어떻게 하나요?"]);
  });

  it("실패하면 입력란에 넣지 않고 예시를 다시 쓸 수 있다", async () => {
    await open({ [ASK]: [failed("MODELDOCK_TIMEOUT")] });
    await userEvent.click(inPanel("GitHub 토큰은 언제 필요한가요?"));
    expect(await screen.findByRole("alert")).toHaveTextContent("MODELDOCK_TIMEOUT 문구");
    expect(question()).toHaveValue("");
    expect(inPanel("GitHub 토큰은 언제 필요한가요?")).toHaveAttribute("aria-disabled", "false");
  });
});

describe("기다리는 동안", () => {
  it("두 번 보낼 수 없고, 취소하면 질문이 돌아오고 늦게 온 답을 버린다", async () => {
    const reply = later();
    const { calls } = await open({ [ASK]: [reply.answer, answered("새 답")] });
    await userEvent.type(question(), "질문{Enter}");
    expect(question()).toHaveAttribute("readonly");
    expect(within(log()).getByRole("status")).toHaveTextContent(
      "답을 만드는 중… 최대 1분 걸릴 수 있습니다.",
    );
    await userEvent.keyboard("{Enter}");
    // 두 번 누르기의 두 번째 누름
    fireEvent.click(inPanel("취소"), { detail: 2 });
    await waitFor(() => expect(sentBodies(calls)).toHaveLength(1));

    await userEvent.click(inPanel("취소"));
    expect(question()).toHaveValue("질문");
    expect(question()).toHaveFocus();
    expect(panel()).toHaveTextContent("취소했습니다. 서버가 앞 질문을 마칠 때까지");
    await reply.resolve(answered("늦은 답"));
    expect(panel()).not.toHaveTextContent("늦은 답");

    await userEvent.click(inPanel("질문 보내기"));
    await within(log()).findByText("새 답");
    expect(panel()).not.toHaveTextContent("취소했습니다.");
    expect(sentBodies(calls)[1].history).toEqual([]);
  });

  it("15초가 지나면 아직 만들고 있다고 알린다", async () => {
    await open({ [ASK]: [later().answer] });
    await userEvent.type(question(), "질문");
    vi.useFakeTimers();
    fireEvent.click(inPanel("질문 보내기"));
    await act(() => vi.advanceTimersByTimeAsync(14_000));
    expect(within(log()).getByRole("status")).toHaveTextContent("답을 만드는 중…");
    await act(() => vi.advanceTimersByTimeAsync(1_500));
    expect(within(log()).getByRole("status")).toHaveTextContent("아직 답을 만들고 있습니다.");
  });
});

describe("실패", () => {
  it("미설정이면 회원에게는 문구만 보이고 질문이 입력란에 남는다", async () => {
    await open({ [ASK]: [failed("MODELDOCK_NOT_CONFIGURED"), answered("답")] });
    await ask("질문");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("MODELDOCK_NOT_CONFIGURED 문구");
    expect(within(alert).queryByRole("link")).not.toBeInTheDocument();
    expect(question()).toHaveValue("질문");
    expect(log()).not.toHaveTextContent("내 질문");
    // 관리자가 연결하면 그대로 다시 보낼 수 있다.
    await userEvent.click(inPanel("질문 보내기"));
    await within(log()).findByText("답");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("관리자에게는 설정 화면의 링크를 준다", async () => {
    await open({ [ASK]: [failed("MODELDOCK_AUTH")] }, { me: admin });
    await ask("질문");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("연결 시험으로 확인해 주세요.");
    expect(within(alert).getByRole("link", { name: "연동과 한도" })).toHaveAttribute(
      "href",
      "/admin/integrations",
    );
  });

  it("429에 시각을 붙이지 않는다", async () => {
    await open({
      [ASK]: [() => errorResponse(429, "RATE_LIMITED", {}, { "Retry-After": "10" })],
    });
    await ask("질문");
    expect((await screen.findByRole("alert")).textContent).toBe("RATE_LIMITED 문구");
    expect(question()).toHaveValue("질문");
  });

  it("422는 입력란에, 503은 오류 번호와 함께 보여 준다", async () => {
    await open({
      [ASK]: [
        () => errorResponse(422, "VALIDATION_ERROR", { question: "질문을 입력해 주세요." }),
        () => errorResponse(503, "SERVICE_UNAVAILABLE"),
      ],
    });
    await ask("질문");
    await waitFor(() => expect(question()).toBeInvalid());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await userEvent.click(inPanel("질문 보내기"));
    expect(await screen.findByRole("alert")).toHaveTextContent("오류 번호 req-1");
  });
});

describe("닫기와 이동", () => {
  it("닫은 사이에 온 답을 버튼과 낭독으로 알리고, 열면 없앤다", async () => {
    const reply = later();
    await open({ [ASK]: [reply.answer] });
    await ask("질문");
    await userEvent.click(inPanel("닫기"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(helpButton()).toHaveFocus();
    await reply.resolve(answered("답"));
    expect(helpButton()).toHaveAccessibleName("AI 도움말, 새 답 있음");
    expect(screen.getByText("AI 도움말의 답이 도착했습니다.")).toBeInTheDocument();
    await userEvent.click(helpButton());
    expect(helpButton()).toHaveAccessibleName("AI 도움말");
    expect(log()).toHaveTextContent("답");
    expect(screen.queryByText("AI 도움말의 답이 도착했습니다.")).not.toBeInTheDocument();
  });

  it("닫은 사이에 실패하면 확인할 오류가 있다고 알린다", async () => {
    const reply = later();
    await open({ [ASK]: [reply.answer] });
    await ask("질문");
    await userEvent.keyboard("{Escape}");
    await reply.resolve(failed("MODELDOCK_TIMEOUT"));
    expect(helpButton()).toHaveAccessibleName("AI 도움말, 확인할 오류 있음");
    await userEvent.click(helpButton());
    expect(question()).toHaveValue("질문");
  });

  it("본문에 초점을 둔 채 Esc로 닫으면 초점을 옮기지 않는다", async () => {
    await open();
    const search = screen.getByRole("searchbox");
    search.focus();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(search).toHaveFocus();
  });

  it("조합 중의 Esc와 다른 곳이 처리한 Esc로는 닫지 않는다", async () => {
    await open();
    fireEvent.keyDown(question(), { key: "Escape", isComposing: true });
    expect(panel()).toBeInTheDocument();
    const handle = (event: Event) => event.preventDefault();
    document.addEventListener("keydown", handle);
    await userEvent.keyboard("{Escape}");
    document.removeEventListener("keydown", handle);
    expect(panel()).toBeInTheDocument();
  });

  it("넓은 화면에서는 이동해도 열려 있고 초점은 새 화면의 h1로 간다", async () => {
    const { router } = await open({ [ASK]: [answered("답")] });
    await ask("질문");
    await within(log()).findByText("답");
    await userEvent.type(question(), "쓰던 글");
    await act(() => router.navigate("/my/programs"));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveFocus());
    expect(log()).toHaveTextContent("답");
    expect(question()).toHaveValue("쓰던 글");
  });

  it("좁은 화면에서는 이동하면 닫히고, 검색 조건만 바뀌면 그대로다", async () => {
    stubWidth(false);
    const { router } = await open();
    await userEvent.type(question(), "쓰던 글");
    await act(() => router.navigate("/?q=a"));
    expect(panel()).toBeInTheDocument();
    await act(() => router.navigate("/my/programs"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveFocus());
    await userEvent.click(helpButton());
    expect(question()).toHaveValue("쓰던 글");
  });

  it("창의 너비가 바뀌어도 열린 채로 초점과 입력이 남는다", async () => {
    const resize = stubWidth(true);
    await open();
    await userEvent.type(question(), "쓰던 글");
    act(() => resize(false));
    expect(panel()).toBeInTheDocument();
    expect(question()).toHaveFocus();
    expect(question()).toHaveValue("쓰던 글");
  });

  it("재설정 화면을 다녀와도 대화가 남는다", async () => {
    const { router } = await open({ [ASK]: [answered("답")] });
    await ask("질문");
    await within(log()).findByText("답");
    await act(() => router.navigate("/reset-password"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await act(() => router.navigate("/"));
    await userEvent.click(helpButton());
    expect(log()).toHaveTextContent("답");
  });

  it("대화를 지우면 처음 상태로 돌아가고 입력란의 글은 남는다", async () => {
    const { calls } = await open({ [ASK]: [answered("답")] });
    expect(within(panel()).queryByRole("button", { name: "대화 지우기" })).not.toBeInTheDocument();
    await ask("질문");
    await within(log()).findByText("답");
    await userEvent.type(question(), "쓰던 글");
    await userEvent.click(inPanel("대화 지우기"));
    expect(within(log()).getAllByRole("button")).toHaveLength(4);
    expect(question()).toHaveFocus();
    expect(question()).toHaveValue("쓰던 글");
    expect(panel()).toHaveTextContent("대화를 지웠습니다.");
    await userEvent.click(inPanel("질문 보내기"));
    await within(log()).findByText("답");
    expect(sentBodies(calls)[1].history).toEqual([]);
  });
});

describe("회원이 바뀔 때", () => {
  const logout = {
    "POST /api/auth/logout": [() => new Response(null, { status: 204 })],
  };
  const clickLogout = () =>
    userEvent.click(screen.getAllByRole("button", { name: "로그아웃" })[0]!);

  it("로그아웃하면 대화와 쓰던 글을 지우고 다음 회원에게 보이지 않는다", async () => {
    const { queryClient } = await open({ ...logout, [ASK]: [answered("관리자의 답")] }, { me: admin });
    await ask("관리자의 질문");
    await within(log()).findByText("관리자의 답");
    await userEvent.type(question(), "쓰던 글");
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain("관리자의");
    await clickLogout();
    await screen.findByText("로그아웃했습니다.");
    expect(document.body).not.toHaveTextContent("관리자의 답");

    act(() => queryClient.setQueryData(["me"], member));
    await userEvent.click(await screen.findByRole("button", { name: "AI 도움말" }));
    expect(question()).toHaveValue("");
    expect(log()).not.toHaveTextContent("관리자의");
    expect(JSON.stringify(queryClient.getMutationCache().getAll().map(({ state }) => state)))
      .not.toContain("관리자의");
  });

  it("기다리던 중에 로그아웃하면 요청을 끊고 답이 나타나지 않는다", async () => {
    const reply = later();
    const { calls, queryClient } = await open({ ...logout, [ASK]: [reply.answer] });
    await ask("질문");
    await waitFor(() => expect(sentBodies(calls)).toHaveLength(1));
    const { signal } = calls.find(([path]) => path === "/api/help")![1]!;
    await clickLogout();
    await screen.findByText("로그아웃했습니다.");
    expect(signal!.aborted).toBe(true);
    act(() => queryClient.setQueryData(["me"], member));
    await reply.resolve(answered("늦은 답"));
    expect(await screen.findByRole("button", { name: "AI 도움말" })).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("늦은 답");
  });

  it("로그아웃에 실패하면 대화가 남는다", async () => {
    await open({
      "POST /api/auth/logout": [() => errorResponse(500, "INTERNAL_ERROR")],
      [ASK]: [answered("답")],
    });
    await ask("질문");
    await within(log()).findByText("답");
    await clickLogout();
    await screen.findByText(/로그아웃하지 못했습니다/);
    expect(log()).toHaveTextContent("답");
  });

  it("다른 탭에서 사람이 바뀌었으면 보내지 않고 지운다", async () => {
    let current = admin;
    const { calls } = await open({
      "GET /api/me": [() => Response.json(current)],
      [ASK]: [answered("관리자의 답")],
    });
    await ask("하나");
    await within(log()).findByText("관리자의 답");
    current = member;
    await ask("둘");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await userEvent.click(helpButton());
    expect(log()).not.toHaveTextContent("관리자의 답");
    expect(question()).toHaveValue("");
    expect(sentBodies(calls)).toHaveLength(1);
  });

  it("답 대신 401이 오면 로그인 화면으로 옮기고 지운다", async () => {
    const { router } = await open({ [ASK]: [() => errorResponse(401, "UNAUTHENTICATED")] });
    await ask("질문");
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(screen.queryByRole("button", { name: /AI 도움말/ })).not.toBeInTheDocument();
  });
});
