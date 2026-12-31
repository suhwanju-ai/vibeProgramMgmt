import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";

import type { Me } from "../features/auth/session";
import type { Feedback } from "../features/feedback/feedback";
import type { Program } from "../features/programs/program";
import {
  errorResponse,
  member,
  preloadPages,
  program,
  renderApp,
  stubApi,
} from "../test-utils";

beforeAll(() => preloadPages());

const PATH = "/my/feedback";
const LIST = "GET /api/feedback";
const NEW = `${LIST}?box=received&status=open&size=1`;
const DETAIL = `/programs/${program.id}`;
const SEND = `POST /api${DETAIL}/feedback`;
const SENT = `${LIST}?box=sent&program_id=${program.id}&size=3`;

const admin: Me = {
  ...member,
  role: "admin",
  imports: { remaining_today: null, daily_limit: null },
};
const idOf = (number: number) => `0193f5a0-4444-7000-8000-00000000000${number}`;
const item = (number: number, overrides: Partial<Feedback> = {}): Feedback => ({
  id: idOf(number),
  program: { id: program.id, name: "MyTool" },
  kind: "improvement",
  body: `의견 글 ${number}`,
  status: "open",
  reply: null,
  author: { name: "김철수" },
  is_author: false,
  can_respond: true,
  can_delete: false,
  created_at: "2026-12-31T01:00:00.000Z",
  updated_at: "2026-12-31T01:00:00.000Z",
  ...overrides,
});
const mine = (number: number, overrides: Partial<Feedback> = {}) =>
  item(number, {
    is_author: true,
    author: { name: member.name },
    can_respond: false,
    can_delete: true,
    ...overrides,
  });
const page =
  (items: Feedback[], overrides: { total?: number; page?: number } = {}) =>
  () =>
    Response.json({ items, total: items.length, page: 1, size: 24, ...overrides });
const failed = () => errorResponse(500, "INTERNAL_ERROR");
const offline = () => Promise.reject(new TypeError("offline"));
const signedOut = () => errorResponse(401, "UNAUTHENTICATED");

function open(path: string, answers: Parameters<typeof stubApi>[0] = {}, me = member) {
  const stub = stubApi({ "GET /api/me": [() => Response.json(me)], ...answers });
  const app = renderApp(path);
  const sent = () =>
    stub.calls
      .filter(([, init]) => init?.method !== "GET")
      .map(([url, init]) => [
        `${init?.method} ${url}`,
        init?.body === undefined ? undefined : JSON.parse(init.body as string),
      ]);
  return { ...stub, ...app, sent };
}
const heading = (name: string) => screen.findByRole("heading", { level: 1, name });
const main = () => within(screen.getByRole("main"));
const button = (name: string) => screen.getByRole("button", { name });
const link = (name: string) => main().getByRole("link", { name });
const box = (name: string) => screen.getByRole("textbox", { name });
const select = (name: string, within_ = main()) => within_.getByRole("combobox", { name });
const items = () =>
  within(screen.getByRole("list", { name: "의견" })).getAllByRole("listitem");
const respond = (name = "MyTool, 김철수의 의견, 답변과 상태") => screen.findByRole("button", { name });
const form = () => {
  const element = button("저장").closest("form")!;
  return within(element);
};
const dialog = () => within(screen.getByRole("dialog"));

describe("메뉴의 새 의견 수", () => {
  const menus = () => screen.getAllByRole("navigation", { name: "주 메뉴" });

  it("1 이상일 때 두 메뉴에 보이고 낭독 이름에 들어간다", async () => {
    open("/", { [NEW]: [page([], { total: 120 })] });
    await heading("프로그램");
    await screen.findAllByText("99+");
    for (const menu of menus()) {
      const target = within(menu).getByRole("link", { name: "의견함, 새 의견 120건" });
      expect(target).toHaveAttribute("href", PATH);
      expect(within(target).getByText("99+")).toHaveAttribute("aria-hidden", "true");
    }
  });

  it("없거나 부르지 못하면 이름만 둔다", async () => {
    const { counts } = open("/", { [NEW]: [() => errorResponse(422, "VALIDATION_ERROR")] });
    await heading("프로그램");
    await waitFor(() => expect(counts[NEW]).toBe(1));
    expect(screen.getAllByRole("link", { name: "의견함" })).toHaveLength(2);
  });

  it("방문자에게는 부르지 않는다", async () => {
    const { counts } = open("/", { "GET /api/me": [signedOut] });
    await screen.findByText("공개된 프로그램이 없습니다.");
    expect(counts[NEW]).toBeUndefined();
  });

  it("다른 사람으로 바뀌면 그 사람의 수를 새로 부른다", async () => {
    let current = member;
    const { queryClient } = open("/", {
      "GET /api/me": [() => Response.json(current)],
      [NEW]: [page([], { total: 3 }), page([], { total: 5 })],
    });
    await screen.findAllByRole("link", { name: "의견함, 새 의견 3건" });
    current = { ...member, id: "0193f5a0-1111-7000-8000-000000000002", name: "김영희" };
    await act(() => queryClient.invalidateQueries({ queryKey: ["me"] }));
    await screen.findAllByRole("link", { name: "의견함, 새 의견 5건" });
  });
});

describe("의견함", () => {
  it("받은 의견을 보여 주고, 글을 해석하지 않는다", async () => {
    const body = "<script>alert(1)</script>\n[x](javascript:alert(1)) https://a.example";
    open(PATH, {
      [LIST]: [
        page([
          item(1, {
            body,
            reply: "<img src=x onerror=alert(1)>",
            status: "done",
            updated_at: "2026-12-31T05:00:00.000Z",
          }),
          item(2, { kind: "opinion" }),
        ]),
      ],
    });
    await screen.findByText("의견 2건");
    const [first, second] = items();
    expect(first).toHaveTextContent(/^개선 요청반영함/);
    expect(first!.querySelector("p.whitespace-pre-wrap")!.textContent).toBe(body);
    expect(within(first!).getByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
    expect(first!.querySelector("script, img, a[href^='http'], a[href^='java']")).toBeNull();
    expect(first).toHaveTextContent("김철수 · 2026년 12월 31일 오전 10:00");
    expect(first).toHaveTextContent("마지막 처리 2026년 12월 31일 오후 2:00");
    expect(second).toHaveTextContent(/^의견접수/);
    expect(second).not.toHaveTextContent("답변내용");
    expect(second).not.toHaveTextContent("마지막 처리");
    expect(screen.queryByRole("button", { name: /삭제/ })).not.toBeInTheDocument();
    expect(link("받은 의견")).toHaveAttribute("aria-current", "page");
    expect(main().queryByRole("link", { name: "전체" })).not.toBeInTheDocument();
  });

  it("회원이 전체를 주소로 열면 받은 의견을 부르고, 관리자는 전체를 본다", async () => {
    const first = open(`${PATH}?box=all`, { [LIST]: [page([item(1)])] });
    await screen.findByText("의견 1건");
    expect(first.calls.map(([url]) => url)).toEqual(["/api/feedback"]);
  });

  it("관리자의 전체", async () => {
    open(`${PATH}?box=all`, { [`${LIST}?box=all`]: [page([])] }, admin);
    await screen.findByText("아직 등록된 의견이 없습니다.");
    expect(link("전체")).toHaveAttribute("aria-current", "page");
    expect(screen.queryByText(/^메뉴의 숫자는/)).not.toBeInTheDocument();
  });

  it("조건을 주소에 두고, 구분을 바꾸면 프로그램 조건을 지운다", async () => {
    const of = `program_id=${program.id}`;
    const { router } = open(`${PATH}?${of}&page=2`, {
      [`${LIST}?${of}&page=2`]: [page([item(1)], { total: 25, page: 2 })],
      [`${LIST}?status=open&${of}`]: [page([])],
      [`${LIST}?box=sent&status=open`]: [page([])],
      [`${LIST}?box=sent`]: [page([])],
    });
    await screen.findByText("의견 25건");
    expect(main().getByText(/^프로그램:/)).toHaveTextContent("프로그램: MyTool");
    await userEvent.selectOptions(select("상태"), "접수");
    await screen.findByText("조건에 맞는 의견이 없습니다.");
    expect(router.state.location.search).toBe(`?status=open&${of}`);
    expect(main().getByText(/^프로그램:/)).toHaveTextContent("프로그램: 선택한 프로그램");

    await userEvent.click(link("보낸 의견"));
    await waitFor(() =>
      expect(router.state.location.search).toBe("?box=sent&status=open"),
    );
    await userEvent.click(await screen.findByRole("button", { name: "조건 모두 지우기" }));
    await screen.findByText("아직 보낸 의견이 없습니다.");
    expect(router.state.location.search).toBe("?box=sent");
    expect(link("프로그램 둘러보기")).toHaveAttribute("href", "/");
  });

  it("프로그램 조건을 ×로 지운다", async () => {
    const { router } = open(`${PATH}?program_id=${program.id}`, {
      [`${LIST}?program_id=${program.id}`]: [page([item(1)])],
      [LIST]: [page([item(1), item(2)])],
    });
    await screen.findByText("의견 1건");
    await userEvent.click(button("프로그램 조건 지우기"));
    expect(await screen.findByText("의견 2건")).toHaveFocus();
    expect(router.state.location.search).toBe("");
  });

  it("긴 글은 앞부분만 넣고, 누르면 펼친다", async () => {
    const long = "가".repeat(301);
    open(PATH, { [LIST]: [page([item(1, { body: long, can_respond: false })])] });
    const more = await screen.findByRole("button", { name: "MyTool, 김철수의 의견, 더 보기" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(long)).not.toBeInTheDocument();
    await userEvent.click(more);
    expect(screen.getByText(long)).toBeInTheDocument();
    expect(button("MyTool, 김철수의 의견, 접기")).toHaveFocus();
  });

  it("불러오지 못하면 구분과 조건을 남기고 다시 시도한다", async () => {
    open(PATH, { [LIST]: [() => errorResponse(422, "VALIDATION_ERROR"), page([item(1)])] });
    await userEvent.click(await screen.findByRole("button", { name: "다시 시도" }));
    await screen.findByText("의견 1건");
    expect(link("보낸 의견")).toBeInTheDocument();
  });

  it("방문자는 로그인으로 보낸다", async () => {
    const { router } = open(`${PATH}?box=sent`, { "GET /api/me": [signedOut] });
    await heading("로그인");
    expect(router.state.location.search).toBe(
      `?next=${encodeURIComponent(`${PATH}?box=sent`)}`,
    );
  });
});

describe("답변과 상태", () => {
  const PATCH = `PATCH /api/feedback/${idOf(1)}`;

  it("상태만 바꾸면 답변을 보내지 않고, 그 의견의 버튼으로 돌아간다", async () => {
    const changed = item(1, { status: "in_progress", reply: "봅니다" });
    const { sent, counts } = open(PATH, {
      [LIST]: [page([item(1, { reply: "봅니다" })]), page([changed])],
      [PATCH]: [() => Response.json(changed)],
      [NEW]: [page([], { total: 1 }), page([])],
    });
    await userEvent.click(await respond());
    expect(select("상태", form())).toHaveFocus();
    expect(select("상태", form())).toHaveValue("open");
    expect(box("답변")).toHaveValue("봅니다");
    await userEvent.selectOptions(select("상태", form()), "검토 중");
    await userEvent.click(button("저장"));
    await screen.findByText("저장했습니다.");
    expect(sent()).toEqual([[PATCH, { status: "in_progress" }]]);
    expect(await respond()).toHaveFocus();
    await waitFor(() => expect(items()[0]).toHaveTextContent(/^개선 요청검토 중/));
    await waitFor(() => expect(counts[NEW]).toBe(2));
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /새 의견/ })).not.toBeInTheDocument(),
    );
  });

  it("답변만 바꾸면 상태를 보내지 않고, 비우면 null을 보낸다", async () => {
    const { sent } = open(PATH, {
      [LIST]: [page([item(1, { reply: "봅니다" })]), page([item(1)])],
      [PATCH]: [() => Response.json(item(1))],
    });
    await userEvent.click(await respond());
    await userEvent.clear(box("답변"));
    await userEvent.type(box("답변"), "  ");
    await userEvent.click(button("저장"));
    await screen.findByText("저장했습니다.");
    expect(sent()).toEqual([[PATCH, { reply: null }]]);
  });

  it("달라진 것이 없으면 보내지 않고 닫는다", async () => {
    const { sent } = open(PATH, { [LIST]: [page([item(1)])] });
    await userEvent.click(await respond());
    await userEvent.click(button("저장"));
    expect(await respond()).toHaveFocus();
    expect(sent()).toEqual([]);
  });

  it("조건에서 빠지면 알림으로 초점을 옮긴다", async () => {
    open(`${PATH}?status=open`, {
      [`${LIST}?status=open`]: [page([item(1), item(2)]), page([item(2)])],
      [PATCH]: [() => Response.json(item(1, { status: "done" }))],
    });
    await userEvent.click((await screen.findAllByRole("button", { name: /답변과 상태$/ }))[0]!);
    await userEvent.selectOptions(select("상태", form()), "반영함");
    await userEvent.click(button("저장"));
    expect((await screen.findByText("저장했습니다.")).parentElement).toHaveFocus();
    await screen.findByText("의견 1건");
    expect(screen.getByText("저장했습니다.").parentElement).toHaveFocus();
  });

  it("2,001자는 보내지 않는다. 서버가 거절하면 입력을 남긴다", async () => {
    const { sent } = open(PATH, {
      [LIST]: [page([item(1)])],
      [PATCH]: [
        () => errorResponse(422, "VALIDATION_ERROR", { reply: "답변 오류" }),
        () => errorResponse(403, "FORBIDDEN"),
      ],
    });
    await userEvent.click(await respond());
    fireEvent.change(box("답변"), { target: { value: "가".repeat(2001) } });
    await userEvent.click(button("저장"));
    await screen.findByText("오류: 2,000자까지 입력할 수 있습니다.");
    expect(box("답변")).toHaveFocus();
    expect(sent()).toEqual([]);

    fireEvent.change(box("답변"), { target: { value: "고칩니다" } });
    await userEvent.click(button("저장"));
    await screen.findByText("오류: 답변 오류");
    expect(box("답변")).toHaveFocus();
    await userEvent.type(box("답변"), "!");
    await userEvent.click(button("저장"));
    expect(await screen.findByRole("alert")).toHaveTextContent("FORBIDDEN 문구");
    expect(box("답변")).toHaveValue("고칩니다!");
  });

  it("없어졌으면 닫고 알린 뒤 목록을 다시 부른다", async () => {
    open(PATH, {
      [LIST]: [page([item(1), item(2)]), page([item(2)])],
      [PATCH]: [() => errorResponse(404, "NOT_FOUND")],
    });
    await userEvent.click((await screen.findAllByRole("button", { name: /답변과 상태$/ }))[0]!);
    await userEvent.type(box("답변"), "글");
    await userEvent.click(button("저장"));
    const notice = await screen.findByText("삭제되었거나 볼 수 없는 의견입니다.");
    expect(notice.parentElement).toHaveFocus();
    await screen.findByText("의견 1건");
    expect(screen.queryByRole("button", { name: "저장" })).not.toBeInTheDocument();
  });

  it("답을 잃은 뒤 처음 값으로 되돌려 저장하면 보냈던 항목을 다시 보낸다", async () => {
    const { sent } = open(PATH, {
      [LIST]: [page([item(1)])],
      [PATCH]: [offline, () => Response.json(item(1))],
    });
    await userEvent.click(await respond());
    await userEvent.selectOptions(select("상태", form()), "반영함");
    await userEvent.type(box("답변"), "쓴 답변");
    await userEvent.click(button("저장"));
    await screen.findByRole("alert");
    await userEvent.selectOptions(select("상태", form()), "접수");
    await userEvent.clear(box("답변"));
    await userEvent.click(button("저장"));
    await screen.findByText("저장했습니다.");
    expect(sent()).toEqual([
      [PATCH, { status: "done", reply: "쓴 답변" }],
      [PATCH, { status: "open", reply: null }],
    ]);
  });

  it("답을 잃은 항목만 다시 보내고, 저장하지 않고 닫으면 목록을 다시 부른다", async () => {
    const { sent, counts } = open(PATH, {
      [LIST]: [page([item(1)]), page([item(1, { status: "done" })])],
      [PATCH]: [failed, failed],
    });
    await userEvent.click(await respond());
    await userEvent.selectOptions(select("상태", form()), "반영함");
    await userEvent.click(button("저장"));
    await screen.findByRole("alert");
    // 쓰던 카드가 사라지지 않게 닫을 때까지 기다린다.
    expect(counts[LIST]).toBe(1);
    await userEvent.selectOptions(select("상태", form()), "접수");
    await userEvent.click(button("저장"));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1]).toEqual([PATCH, { status: "open" }]);
    await waitFor(() => expect(button("저장")).toHaveAttribute("aria-disabled", "false"));
    await userEvent.click(button("취소"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(items()[0]).toHaveTextContent(/^개선 요청반영함/));
  });

  it("보내기 전의 확인에 실패했으면 되돌린 항목을 보내지 않는다", async () => {
    let connected = true;
    const { sent } = open(PATH, {
      "GET /api/me": [() => (connected ? Response.json(member) : offline())],
      [LIST]: [page([item(1)])],
    });
    await userEvent.click(await respond());
    await userEvent.type(box("답변"), "글");
    connected = false;
    await userEvent.click(button("저장"));
    await screen.findByRole("alert");
    connected = true;
    await userEvent.clear(box("답변"));
    await userEvent.click(button("저장"));
    expect(await respond()).toHaveFocus();
    expect(sent()).toEqual([]);
  });

  it("저장하는 중에 뜬 이탈 확인은 저장되면 닫힌다", async () => {
    let answer = (_: Response) => {};
    const { router } = open(PATH, {
      [LIST]: [page([item(1)])],
      [PATCH]: [() => new Promise<Response>((resolve) => (answer = resolve))],
    });
    await userEvent.click(await respond());
    await userEvent.type(box("답변"), "글");
    await userEvent.click(button("저장"));
    await userEvent.click(screen.getAllByRole("link", { name: "내 설정" })[0]!);
    expect(screen.getByRole("dialog", { name: "저장하지 않고 나갈까요?" })).toBeInTheDocument();
    await act(async () => answer(Response.json(item(1, { reply: "글" }))));
    await screen.findByText("저장했습니다.");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(await respond()).toHaveFocus();
    expect(router.state.location.pathname).toBe(PATH);
    await userEvent.click(screen.getAllByRole("link", { name: "내 설정" })[0]!);
    await heading("내 설정");
  });

  it("고친 채로 취소하거나 조건, 다른 의견, 메뉴로 가면 묻는다", async () => {
    const { router } = open(PATH, {
      [LIST]: [page([item(1), item(2)])],
      [`${LIST}?kind=opinion`]: [page([])],
    });
    const buttons = await screen.findAllByRole("button", { name: /답변과 상태$/ });
    await userEvent.click(buttons[0]!);
    await userEvent.type(box("답변"), "쓰는 중");

    const stay = async () => {
      expect(screen.getByRole("dialog", { name: "저장하지 않고 나갈까요?" })).toBeInTheDocument();
      expect(button("계속 작성")).toHaveFocus();
      await userEvent.click(button("계속 작성"));
      expect(box("답변")).toHaveValue("쓰는 중");
    };
    await userEvent.click(button("취소"));
    await stay();
    await userEvent.click(respondButton());
    await stay();
    await userEvent.selectOptions(select("종류"), "의견");
    await stay();
    expect(select("종류")).toHaveValue("");
    await userEvent.click(link("보낸 의견"));
    await stay();
    await userEvent.click(screen.getAllByRole("link", { name: "내 설정" })[0]!);
    await stay();
    expect(router.state.location.pathname + router.state.location.search).toBe(PATH);

    await userEvent.selectOptions(select("종류"), "의견");
    await userEvent.click(button("나가기"));
    await screen.findByText("조건에 맞는 의견이 없습니다.");
    expect(router.state.location.search).toBe("?kind=opinion");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  const respondButton = () => button("MyTool, 김철수의 의견, 답변과 상태");

  it("양식이 열린 동안에는 창에 돌아와도 목록을 다시 부르지 않는다", async () => {
    const { counts } = open(PATH, { [LIST]: [page([item(1)])] });
    const comeBack = () => act(async () => void window.dispatchEvent(new Event("visibilitychange")));
    await respond();
    await comeBack();
    await waitFor(() => expect(counts[LIST]).toBe(2));
    await userEvent.click(await respond());
    const seen = counts[NEW]!;
    await comeBack();
    await waitFor(() => expect(counts[NEW]).toBeGreaterThan(seen));
    expect(counts[LIST]).toBe(2);
  });

  it("로그인이 끝나면 묻지 않고 옮기고, 돌아오면 고친 항목만 되살린다", async () => {
    let signedIn = true;
    const { router, sent } = open(PATH, {
      "GET /api/me": [() => (signedIn ? Response.json(member) : signedOut())],
      // 그사이 다른 사람이 상태를 바꿨다.
      [LIST]: [page([item(1)]), page([item(1, { status: "done" })])],
      "POST /api/auth/login": [
        () => {
          signedIn = true;
          return Response.json(member);
        },
      ],
      [PATCH]: [() => Response.json(item(1, { status: "done", reply: "쓰던 답변" }))],
    });
    await userEvent.click(await respond());
    await userEvent.type(box("답변"), "쓰던 답변");
    signedIn = false;
    await userEvent.click(button("저장"));
    await heading("로그인");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/^이메일/), "user@example.com");
    await userEvent.type(screen.getByLabelText("비밀번호"), "password-1234");
    await userEvent.click(button("로그인"));
    await heading("의견함");
    expect(router.state.location.pathname).toBe(PATH);
    expect(await screen.findByRole("textbox", { name: "답변" })).toHaveValue("쓰던 답변");
    expect(select("상태", form())).toHaveValue("done");
    await userEvent.click(button("저장"));
    await screen.findByText("저장했습니다.");
    expect(sent().at(-1)).toEqual([PATCH, { reply: "쓰던 답변" }]);
  });
});

describe("의견 삭제", () => {
  const DELETE = `DELETE /api/feedback/${idOf(1)}`;
  const SENT_LIST = `${LIST}?box=sent`;
  const remove = "MyTool, 내 의견, 삭제";

  it("작성자는 확인한 뒤 지우고, 답변 버튼은 없다", async () => {
    const { sent } = open(`${PATH}?box=sent`, {
      [SENT_LIST]: [page([mine(1, { body: "가".repeat(101), reply: "네" })]), page([])],
      [DELETE]: [failed, () => new Response(null, { status: 204 })],
    });
    await screen.findByText(/내가 씀/);
    expect(screen.queryByRole("button", { name: /답변과 상태/ })).not.toBeInTheDocument();
    await userEvent.click(button(remove));
    expect(screen.getByRole("dialog", { name: "이 의견을 삭제할까요?" })).toHaveAccessibleDescription(
      `MyTool · 개선 요청 ${"가".repeat(100)}… 답변도 함께 지워집니다. 되돌릴 수 없습니다.`,
    );
    expect(button("취소")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(button(remove)).toHaveFocus();

    await userEvent.click(button(remove));
    await userEvent.click(button("의견 삭제"));
    expect(await dialog().findByRole("alert")).toHaveTextContent("INTERNAL_ERROR 문구");
    await userEvent.click(button("의견 삭제"));
    expect((await screen.findByText("의견을 삭제했습니다.")).parentElement).toHaveFocus();
    await screen.findByText("아직 보낸 의견이 없습니다.");
    expect(sent()).toHaveLength(2);
  });

  it("이미 없으면 이유를 가리지 않고 알린다. 관리자에게는 알림이 없음을 말한다", async () => {
    open(
      `${PATH}?box=all`,
      {
        [`${LIST}?box=all`]: [page([item(1, { can_delete: true })]), page([])],
        [DELETE]: [() => errorResponse(404, "NOT_FOUND")],
      },
      admin,
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "MyTool, 김철수의 의견, 삭제" }),
    );
    expect(dialog().getByText(/작성자에게 알림이 가지 않습니다\.$/)).toHaveTextContent(
      "되돌릴 수 없습니다. 작성자에게 알림이 가지 않습니다.",
    );
    await userEvent.click(button("의견 삭제"));
    await screen.findByText("삭제되었거나 볼 수 없는 의견입니다.");
  });

  it("마지막 쪽이 비면 앞쪽으로 옮긴다", async () => {
    const { router } = open(`${PATH}?box=sent&page=2`, {
      [`${SENT_LIST}&page=2`]: [
        page([mine(1)], { total: 25, page: 2 }),
        page([], { total: 24, page: 2 }),
      ],
      [SENT_LIST]: [page([mine(2)], { total: 24 })],
      [DELETE]: [() => new Response(null, { status: 204 })],
    });
    await userEvent.click(await screen.findByRole("button", { name: remove }));
    await userEvent.click(button("의견 삭제"));
    await screen.findByText("의견 글 2");
    expect(router.state.location.search).toBe("?box=sent");
    expect(screen.getByText("의견을 삭제했습니다.")).toBeInTheDocument();
  });
});

describe("상세의 의견 패널", () => {
  const others: Partial<Program> = { is_owner: false, can_edit: false };
  const detail =
    (overrides: Partial<Program> = others) =>
    () =>
      Response.json({ ...program, ...overrides });
  const panel = () => within(screen.getByRole("region", { name: "의견과 개선 요청" }));
  const SENT_NOTICE = "의견을 보냈습니다. 답변은 의견함의 '보낸 의견'에서 볼 수 있습니다.";

  async function openDetail(answers: Parameters<typeof stubApi>[0] = {}, me = member) {
    const app = open(DETAIL, { [`GET /api${DETAIL}`]: [detail()], ...answers }, me);
    await heading("MyTool");
    return app;
  }
  async function write(text = "좋습니다") {
    await userEvent.click(button("의견 남기기"));
    await userEvent.click(screen.getByRole("radio", { name: "의견" }));
    await userEvent.type(box("내용 필수"), text);
  }

  it("방문자에게는 로그인 링크만 있고 의견을 부르지 않는다", async () => {
    const { calls, counts } = await openDetail({ "GET /api/me": [signedOut] });
    expect(panel().getByText("로그인하면 의견이나 개선 요청을 남길 수 있습니다.")).toBeVisible();
    expect(panel().getByRole("link", { name: "로그인" })).toHaveAttribute(
      "href",
      `/login?next=${encodeURIComponent(DETAIL)}`,
    );
    expect(calls).toHaveLength(1);
    expect(Object.keys(counts).filter((key) => key.includes("feedback"))).toEqual([]);
  });

  it("소유자에게는 받은 수와 링크만 있다", async () => {
    await openDetail({
      [`GET /api${DETAIL}`]: [detail({})],
      [`${LIST}?program_id=${program.id}&size=1`]: [page([], { total: 5 })],
    });
    expect(await panel().findByText(/받은 의견 5건/)).toBeInTheDocument();
    expect(panel().getByRole("link", { name: "의견함에서 보기" })).toHaveAttribute(
      "href",
      `${PATH}?program_id=${program.id}`,
    );
    expect(panel().queryByRole("button")).not.toBeInTheDocument();
  });

  it("소유자가 아닌 관리자는 전체에서 세고, 의견도 남길 수 있다", async () => {
    await openDetail(
      { [`${LIST}?box=all&program_id=${program.id}&size=1`]: [page([], { total: 2 })] },
      admin,
    );
    expect(await panel().findByRole("link", { name: "의견함에서 보기" })).toHaveAttribute(
      "href",
      `${PATH}?box=all&program_id=${program.id}`,
    );
    expect(panel().getByRole("button", { name: "의견 남기기" })).toBeInTheDocument();
  });

  it("내가 남긴 의견은 최근 3건까지 보이고 상세에서 지운다. 답변 버튼은 없다", async () => {
    await openDetail(
      {
        [SENT]: [
          page([mine(1, { can_respond: true }), mine(2), mine(3)], { total: 4 }),
          page([mine(2), mine(3)]),
        ],
        [`DELETE /api/feedback/${idOf(1)}`]: [() => new Response(null, { status: 204 })],
      },
      admin,
    );
    await panel().findByRole("heading", { level: 3, name: "내가 남긴 의견" });
    expect(panel().getByRole("link", { name: "모두 보기" })).toHaveAttribute(
      "href",
      `${PATH}?box=sent&program_id=${program.id}`,
    );
    expect(panel().queryByRole("button", { name: /답변과 상태/ })).not.toBeInTheDocument();
    await userEvent.click(panel().getAllByRole("button", { name: "MyTool, 내 의견, 삭제" })[0]!);
    await userEvent.click(button("의견 삭제"));
    expect((await screen.findByText("의견을 삭제했습니다.")).parentElement).toHaveFocus();
    expect(screen.queryByText("의견 글 1")).not.toBeInTheDocument();
  });

  it("빈 채로 보내면 종류로 가고, 2,001자는 보내지 않는다", async () => {
    const { sent } = await openDetail();
    expect(panel().queryByText("내가 남긴 의견")).not.toBeInTheDocument();
    const toggle = button("의견 남기기");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const radio = screen.getByRole("radio", { name: "의견" });
    expect(radio).toHaveFocus();
    expect(radio).not.toBeChecked();
    await userEvent.click(button("보내기"));
    await screen.findByText("오류: 의견과 개선 요청 중 하나를 골라 주세요.");
    expect(screen.getByText("오류: 내용을 입력해 주세요.")).toBeInTheDocument();
    expect(radio).toHaveFocus();

    await userEvent.click(radio);
    fireEvent.change(box("내용 필수"), { target: { value: "가".repeat(2001) } });
    expect(screen.getByText("2,001 / 2,000자")).toBeInTheDocument();
    await userEvent.click(button("보내기"));
    await screen.findByText("오류: 2,000자까지 입력할 수 있습니다.");
    expect(box("내용 필수")).toHaveFocus();
    expect(sent()).toEqual([]);
  });

  it("보내면 양식을 닫고 알린 뒤 맨 앞에 더한다", async () => {
    const { sent } = await openDetail({
      [SENT]: [page([mine(1)]), page([mine(2, { body: "좋습니다" }), mine(1)])],
      [SEND]: [() => Response.json(mine(2, { body: "좋습니다" }), { status: 201 })],
    });
    await panel().findByText("의견 글 1");
    await write(" 좋습니다 ");
    await userEvent.click(button("보내기"));
    expect((await screen.findByText(SENT_NOTICE)).parentElement).toHaveFocus();
    expect(sent()).toEqual([[SEND, { kind: "opinion", body: "좋습니다" }]]);
    expect(button("의견 남기기")).toHaveAttribute("aria-expanded", "false");
    await waitFor(() =>
      expect(
        panel()
          .getAllByRole("listitem")
          .map((entry) => entry.querySelector(".whitespace-pre-wrap")!.textContent),
      ).toEqual(["좋습니다", "의견 글 1"]),
    );
    await userEvent.click(button("의견 남기기"));
    expect(screen.queryByText(SENT_NOTICE)).not.toBeInTheDocument();
    expect(box("내용 필수")).toHaveValue("");
    expect(screen.getByRole("radio", { name: "의견" })).not.toBeChecked();
  });

  it("횟수를 넘기거나 볼 수 없게 됐으면 이유를 알리고 입력을 남긴다", async () => {
    const { counts } = await openDetail({
      [SEND]: [
        () => errorResponse(429, "RATE_LIMITED", {}, { "Retry-After": "600" }),
        () => errorResponse(404, "NOT_FOUND"),
      ],
    });
    await write();
    await userEvent.click(button("보내기"));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/RATE_LIMITED 문구.*\d+:\d\d 이후 다시 시도할 수 있습니다\./);
    expect(alert).toHaveFocus();
    await userEvent.click(button("보내기"));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "삭제되었거나 볼 수 없는 프로그램입니다.",
      ),
    );
    expect(box("내용 필수")).toHaveValue("좋습니다");
    // 다른 창에 옮겨 적고 돌아와도 404 화면으로 바뀌지 않는다.
    await act(async () => void window.dispatchEvent(new Event("visibilitychange")));
    expect(counts[`GET /api${DETAIL}`]).toBe(1);
  });

  it("답을 잃었어도 새로 생긴 같은 의견이 있으면 보낸 것으로 본다", async () => {
    const same = { kind: "opinion", body: "좋습니다" } as const;
    await openDetail({
      [SENT]: [page([mine(1, same)]), page([mine(2, same), mine(1, same)])],
      [SEND]: [offline],
    });
    await panel().findByText("좋습니다");
    await write();
    await userEvent.click(button("보내기"));
    await screen.findByText(SENT_NOTICE);
  });

  it("전에 쓴 같은 의견뿐이면 오류로 남기고, 확인하지 못했으면 그렇게 말한다", async () => {
    const unsure = "이미 보내졌을 수 있습니다. 내가 남긴 의견을 확인한 뒤 다시 보내 주세요.";
    const old = page([mine(1, { kind: "opinion", body: "좋습니다" })]);
    await openDetail({
      [SENT]: [old, old, () => errorResponse(422, "VALIDATION_ERROR")],
      [SEND]: [offline],
    });
    await panel().findByText("좋습니다");
    await write();
    await userEvent.click(button("보내기"));
    expect(await screen.findByRole("alert")).toHaveTextContent("서버에 연결하지 못했습니다.");
    expect(screen.queryByText(unsure)).not.toBeInTheDocument();
    await userEvent.click(button("보내기"));
    expect(await screen.findByText(unsure)).toBeInTheDocument();
    expect(box("내용 필수")).toHaveValue("좋습니다");
  });

  it("쓰던 글이 있으면 취소하거나 떠날 때 묻는다", async () => {
    const { router } = await openDetail();
    await write();
    await userEvent.click(button("취소"));
    expect(screen.getByRole("dialog", { name: "보내지 않고 나갈까요?" })).toBeInTheDocument();
    await userEvent.click(button("계속 작성"));
    await userEvent.click(screen.getAllByRole("link", { name: "내 설정" })[0]!);
    await userEvent.click(button("계속 작성"));
    expect(router.state.location.pathname).toBe(DETAIL);
    expect(box("내용 필수")).toHaveValue("좋습니다");
    await userEvent.click(button("취소"));
    await userEvent.click(button("나가기"));
    expect(button("의견 남기기")).toHaveFocus();
    await userEvent.click(screen.getAllByRole("link", { name: "내 설정" })[0]!);
    await heading("내 설정");
  });

  it("관리자가 의견을 쓰다가 프로그램을 지우면 붙잡지 않는다", async () => {
    const { router } = await openDetail(
      {
        [`GET /api${DETAIL}`]: [detail({ is_owner: false })],
        [`DELETE /api${DETAIL}`]: [() => new Response(null, { status: 204 })],
      },
      admin,
    );
    await write();
    await userEvent.click(button("삭제"));
    await userEvent.click(button("프로그램 삭제"));
    await heading("프로그램 관리");
    expect(router.state.location.pathname).toBe("/admin/programs");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("다른 프로그램을 지운 기록으로 돌아갈 때는 묻는다", async () => {
    const other = "0193f5a0-2222-7000-8000-000000000009";
    const { router } = await openDetail(
      {
        [`GET /api${DETAIL}`]: [detail({ is_owner: false })],
        [`GET /api/programs/${other}`]: [detail({ ...others, id: other, name: "Other" })],
        [`DELETE /api${DETAIL}`]: [() => new Response(null, { status: 204 })],
      },
      admin,
    );
    await userEvent.click(button("삭제"));
    await userEvent.click(button("프로그램 삭제"));
    await heading("프로그램 관리");
    await act(() => router.navigate(`/programs/${other}`));
    await heading("Other");
    await write();
    await act(() => router.navigate(-1));
    expect(
      await screen.findByRole("dialog", { name: "보내지 않고 나갈까요?" }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(`/programs/${other}`);
  });

  it("보내는 중에 뜬 이탈 확인은 보내지면 닫힌다", async () => {
    let answer = (_: Response) => {};
    const { router } = await openDetail({
      [SEND]: [() => new Promise<Response>((resolve) => (answer = resolve))],
    });
    await write();
    await userEvent.click(button("보내기"));
    await userEvent.click(screen.getAllByRole("link", { name: "내 설정" })[0]!);
    expect(screen.getByRole("dialog", { name: "보내지 않고 나갈까요?" })).toBeInTheDocument();
    await act(async () => answer(Response.json(mine(1), { status: 201 })));
    expect((await screen.findByText(SENT_NOTICE)).parentElement).toHaveFocus();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe(DETAIL);
    await userEvent.click(screen.getAllByRole("link", { name: "내 설정" })[0]!);
    await heading("내 설정");
  });

  it("쓰는 중에 다른 탭에서 로그아웃하면 상세의 내용을 남기지 않고 로그인으로 옮긴다", async () => {
    let signedIn = true;
    const { router } = await openDetail({
      "GET /api/me": [() => (signedIn ? Response.json(member) : signedOut())],
    });
    await write();
    signedIn = false;
    await act(async () => void window.dispatchEvent(new Event("visibilitychange")));
    await heading("로그인");
    expect(router.state.location.pathname).toBe("/login");
    expect(screen.queryByText("MyTool")).not.toBeInTheDocument();
    expect(screen.queryByText("좋습니다")).not.toBeInTheDocument();
  });

  it("로그인이 끝나면 묻지 않고 옮기고, 돌아오면 쓰던 글을 되살린다", async () => {
    let signedIn = true;
    await openDetail({
      "GET /api/me": [() => (signedIn ? Response.json(member) : signedOut())],
      "POST /api/auth/login": [
        () => {
          signedIn = true;
          return Response.json(member);
        },
      ],
    });
    await write();
    signedIn = false;
    await userEvent.click(button("보내기"));
    await heading("로그인");
    await userEvent.type(screen.getByLabelText(/^이메일/), "user@example.com");
    await userEvent.type(screen.getByLabelText("비밀번호"), "password-1234");
    await userEvent.click(button("로그인"));
    expect(await heading("MyTool")).toBeInTheDocument();
    expect(await screen.findByRole("textbox", { name: "내용 필수" })).toHaveValue("좋습니다");
    expect(screen.getByRole("radio", { name: "의견" })).toBeChecked();
    expect(panel().getByText("로그인하기 전에 입력하던 내용을 되살렸습니다.")).toBeInTheDocument();
  });
});
