import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";

import type { Member } from "../features/admin/members";
import {
  errorResponse,
  listResponse,
  member as me,
  preloadPages,
  programItem,
  renderApp,
  stubApi,
} from "../test-utils";

beforeAll(() => preloadPages());

const PATH = "/admin/members";
const LIST = "GET /api/admin/users";
const PENDING_COUNT = `${LIST}?status=pending&size=1`;
const PENDING_LIST = `${LIST}?status=pending`;
const admin = { ...me, name: "김켄네스", email: "kenneth@example.com", role: "admin" as const };
const person = (number: number, overrides: Partial<Member> = {}): Member => ({
  id: `0193f5a0-4444-7000-8000-00000000000${number}`,
  email: `user${number}@example.com`,
  name: `회원 ${number}`,
  role: "member",
  status: "active",
  created_at: "2026-12-26T18:00:00.000Z",
  ...overrides,
});
const self = person(9, { id: admin.id, email: admin.email, name: admin.name, role: "admin" });
const jimin = person(1, { name: "박지민", email: "jimin@example.com", status: "pending" });
const sua = person(2, { name: "이수아", email: "sua@example.com" });
const minho = person(3, { name: "최민호", email: "minho@example.com", status: "suspended" });

const signedIn = () => Response.json(admin);
const page =
  (items: Member[], overrides = {}) =>
  () =>
    Response.json({ items, total: items.length, page: 1, size: 24, ...overrides });
const offline = () => Promise.reject<Response>(new TypeError("Failed to fetch"));
const patchOf = ({ id }: Member) => `PATCH /api/admin/users/${id}`;
const linkOf = ({ id }: Member) => `POST /api/admin/users/${id}/reset-link`;
const saved = (member: Member) => () => Response.json(member);
const searchOf = (email: string) => `${LIST}?${new URLSearchParams({ q: email, size: "100" })}`;

const heading = (name: string) => screen.findByRole("heading", { level: 1, name });
const button = (name: string) => screen.getByRole("button", { name });
const row = (name: string) =>
  screen.getAllByRole("row").find((element) => element.textContent.includes(name))!;
const nameOf = (name: string) => within(row(name)).getByText(name).parentElement;
const result = (text: string) => screen.findByText(text);
const sent = (calls: ReturnType<typeof stubApi>["calls"], method: string) =>
  calls.filter(([, init]) => init?.method === method);

async function open(answers: Parameters<typeof stubApi>[0] = {}, path = PATH) {
  const stub = stubApi({
    "GET /api/me": [signedIn],
    [LIST]: [page([jimin, sua, minho, self])],
    [PENDING_COUNT]: [page([], { size: 1 })],
    ...answers,
  });
  const app = renderApp(path);
  await heading("회원 관리");
  return { ...stub, ...app };
}

async function openTable(...args: Parameters<typeof open>) {
  const app = await open(...args);
  await screen.findByRole("table", { name: "회원" });
  return app;
}

describe("들어가기", () => {
  it("회원에게는 403 화면이고 회원 정보를 부르지 않는다", async () => {
    const { calls } = stubApi({ "GET /api/me": [() => Response.json(me)] });
    renderApp(PATH);
    await heading("이 페이지를 볼 권한이 없습니다");
    expect(screen.queryByRole("link", { name: "회원 관리" })).not.toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it("방문자는 로그인 화면으로 보낸다", async () => {
    stubApi();
    const { router } = renderApp(PATH);
    await heading("로그인");
    expect(router.state.location.search).toBe("?next=%2Fadmin%2Fmembers");
  });
});

describe("목록", () => {
  it("상태에 맞는 버튼을 보여 주고, 본인에게는 정지가 없다", async () => {
    await openTable();
    expect(await result("회원 4명")).toHaveAttribute("role", "status");
    const controls = (name: string) =>
      [...row(name).querySelectorAll("button, a")].map((control) => control.textContent);
    expect(controls("박지민")).toEqual(["승인", "가입 거절"]);
    expect(controls("이수아")).toEqual(["재설정 링크", "정지", "프로그램 보기"]);
    expect(controls("최민호")).toEqual(["정지 해제", "프로그램 보기"]);
    expect(controls("김켄네스")).toEqual(["재설정 링크", "프로그램 보기"]);
    expect(row("김켄네스")).toHaveTextContent("김켄네스관리자나kenneth@example.com");
    expect(row("박지민")).toHaveTextContent("2026년 12월 27일");
    expect(row("박지민")).toHaveTextContent("승인 대기");
    expect(
      screen.getByRole("link", { name: "이수아(sua@example.com) 프로그램 보기" }),
    ).toHaveAttribute("href", `/admin/programs?owner_id=${sua.id}`);
  });

  it("승인된 회원에게만 등록한 프로그램 수를 보여 준다", async () => {
    await openTable({
      [`GET /api/programs?owner_id=${sua.id}&size=1`]: [page([], { total: 5, size: 1 })],
    });
    expect(await within(row("이수아")).findByRole("cell", { name: /5개/ })).toBeInTheDocument();
    expect(row("박지민")).not.toHaveTextContent("개");
  });

  it("승인 대기 안내를 누르면 그 조건으로 가고 안내가 사라진다", async () => {
    const { router } = await openTable({
      [PENDING_COUNT]: [page([jimin], { size: 1 })],
      [PENDING_LIST]: [page([jimin])],
    });
    expect(await screen.findByText(/승인을 기다리는 회원이 1명 있습니다\./)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: "승인 대기만 보기" }));
    expect(await result("회원 1명")).toHaveFocus();
    expect(router.state.location.search).toBe("?status=pending");
    expect(screen.getByRole("combobox", { name: "상태" })).toHaveValue("pending");
    expect(screen.queryByText(/승인을 기다리는 회원이/)).not.toBeInTheDocument();
  });

  it("승인 대기 수를 받지 못해도 알리지 않는다", async () => {
    await openTable({ [PENDING_COUNT]: [() => errorResponse(422, "VALIDATION_ERROR")] });
    await result("회원 4명");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("검색과 상태를 함께 적용하고 쪽은 처음으로 돌린다", async () => {
    const { router } = await openTable(
      {
        [`${LIST}?page=2`]: [page([sua], { total: 30, page: 2 })],
        [`${LIST}?q=sua`]: [page([sua])],
        [`${LIST}?q=sua&status=active`]: [page([sua])],
      },
      `${PATH}?page=2`,
    );
    const search = screen.getByRole("searchbox", { name: "이름 또는 이메일 검색" });
    await userEvent.type(search, "sua{Enter}");
    await waitFor(() => expect(router.state.location.search).toBe("?q=sua"));
    expect(search).toHaveFocus();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "상태" }), "활성");
    await waitFor(() => expect(router.state.location.search).toBe("?q=sua&status=active"));
    await result("회원 1명");
  });

  it("틀린 조건과 100자를 넘는 검색어는 보내지 않는다", async () => {
    const { calls } = await openTable({}, `${PATH}?status=gone&page=0&q=${"a".repeat(101)}`);
    expect(calls.map(([url]) => url)).toContain("/api/admin/users");
    await userEvent.type(screen.getByRole("searchbox"), "b".repeat(101));
    expect(await screen.findByText("오류: 100자까지 입력할 수 있습니다.")).toBeInTheDocument();
  });

  it.each([
    ["?status=pending", "승인을 기다리는 회원이 없습니다.", "모든 회원 보기"],
    ["?q=x&status=pending", "조건에 맞는 회원이 없습니다.", "조건 모두 지우기"],
    ["?q=x", "조건에 맞는 회원이 없습니다.", "조건 모두 지우기"],
  ])("%s 결과가 없으면 조건을 지울 수 있다", async (search, text, action) => {
    const { router } = await open({ [LIST + search]: [page([])] }, PATH + search);
    await result(text);
    await userEvent.click(button(action));
    await result("회원 4명");
    expect(router.state.location.search).toBe("");
  });

  it("주소로 연 빈 쪽은 옮기지 않고 첫 쪽으로 가는 링크를 둔다", async () => {
    const { router } = await open(
      { [`${LIST}?page=5`]: [page([], { total: 4, page: 5 })] },
      `${PATH}?page=5`,
    );
    await result("이 쪽에는 회원이 없습니다.");
    await userEvent.click(screen.getByRole("link", { name: "첫 쪽으로" }));
    await result("회원 4명");
    expect(router.state.location.search).toBe("");
  });

  it("불러오지 못하면 검색을 남기고 다시 시도한다", async () => {
    await open({ [LIST]: [() => errorResponse(422, "VALIDATION_ERROR"), page([sua])] });
    await screen.findByRole("alert");
    expect(screen.getByRole("searchbox")).toBeInTheDocument();
    await userEvent.click(button("다시 시도"));
    await result("회원 1명");
  });
});

describe("상태 바꾸기", () => {
  const approve = "박지민(jimin@example.com) 승인";

  it.each([
    [jimin, "승인", "박지민님의 가입을 승인할까요?", "승인", "active", "의 가입을 승인했습니다."],
    [
      jimin,
      "가입 거절",
      "박지민님의 가입을 거절할까요?",
      "가입 거절",
      "suspended",
      "의 가입을 거절했습니다.",
    ],
    [sua, "정지", "이수아님을 정지할까요?", "정지", "suspended", "을 정지했습니다."],
    [
      minho,
      "정지 해제",
      "최민호님의 정지를 해제할까요?",
      "정지 해제",
      "active",
      "의 정지를 해제했습니다.",
    ],
  ] as const)(
    "%o %s",
    async (target, action, title, confirmLabel, status, message) => {
      const { calls } = await openTable({
        [patchOf(target)]: [saved({ ...target, status })],
        [LIST]: [
          page([jimin, sua, minho]),
          page([jimin, sua, minho].map((item) => (item === target ? { ...item, status } : item))),
        ],
      });
      await userEvent.click(button(`${target.name}(${target.email}) ${action}`));
      const dialog = screen.getByRole("dialog", { name: title });
      expect(dialog).toHaveAccessibleDescription(new RegExp(`^${target.email}`));
      expect(within(dialog).getByRole("button", { name: "취소" })).toHaveFocus();
      expect(sent(calls, "PATCH")).toEqual([]);

      await userEvent.click(within(dialog).getByRole("button", { name: confirmLabel }));
      const notice = await screen.findByText(`${target.name}님(${target.email})${message}`);
      expect(notice.parentElement).toHaveAttribute("role", "status");
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(nameOf(target.name)).toHaveFocus();
      expect(sent(calls, "PATCH").map(([, init]) => init?.body)).toEqual([
        JSON.stringify({ status }),
      ]);
    },
  );

  it("Esc로 닫으면 연 버튼으로 돌아가고 바꾸지 않는다", async () => {
    const { calls } = await openTable();
    await userEvent.click(button(approve));
    await userEvent.keyboard("{Escape}");
    expect(button(approve)).toHaveFocus();
    expect(sent(calls, "PATCH")).toEqual([]);
  });

  it("관리자를 정지하면 모든 회원의 링크가 무효가 됨을, 풀면 관리자 권한을 알린다", async () => {
    const other = person(4, { name: "다른 관리자", role: "admin" });
    const stopped = person(5, { name: "쉬는 관리자", role: "admin", status: "suspended" });
    await openTable({ [LIST]: [page([other, stopped, sua, minho])] });
    const describe = async (name: string) => {
      await userEvent.click(button(name));
      const text = screen.getByRole("dialog").textContent;
      await userEvent.keyboard("{Escape}");
      return text;
    };
    expect(await describe("다른 관리자(user4@example.com) 정지")).toContain(
      "모든 회원의 쓰지 않은 재설정 링크가 무효가 됩니다.",
    );
    expect(await describe("이수아(sua@example.com) 정지")).toContain(
      "아직 쓰지 않은 재설정 링크는 무효가 됩니다.",
    );
    expect(await describe("쉬는 관리자(user5@example.com) 정지 해제")).toContain(
      "관리자 권한으로 로그인할 수 있게 됩니다.",
    );
    const restore = await describe("최민호(minho@example.com) 정지 해제");
    expect(restore).toContain("가입을 거절했던 사람이라면 가입이 승인됩니다.");
    expect(restore).not.toContain("관리자 권한");
  });

  it("조건에서 빠지면 알림으로 초점을 옮긴다", async () => {
    await openTable(
      {
        [PENDING_LIST]: [page([jimin, person(5, { status: "pending" })]), page([person(5)])],
        [patchOf(jimin)]: [saved({ ...jimin, status: "active" })],
      },
      `${PATH}?status=pending`,
    );
    await userEvent.click(button(approve));
    await userEvent.click(button("승인"));
    const notice = await screen.findByText(/가입을 승인했습니다\./);
    expect(notice.parentElement).toHaveFocus();
    await waitFor(() => expect(screen.queryByText("박지민")).not.toBeInTheDocument());
    expect(notice.parentElement).toHaveFocus();

    await userEvent.selectOptions(screen.getByRole("combobox", { name: "상태" }), "모든 상태");
    expect(screen.queryByText(/가입을 승인했습니다\./)).not.toBeInTheDocument();
  });

  it("처리해서 쪽이 비면 마지막 쪽으로 옮기고 알림을 남긴다", async () => {
    const { router } = await openTable(
      {
        [`${PENDING_LIST}&page=2`]: [
          page([jimin], { total: 25, page: 2 }),
          page([], { total: 24, page: 2 }),
        ],
        [PENDING_LIST]: [page([person(5, { status: "pending" })], { total: 24 })],
        [patchOf(jimin)]: [saved({ ...jimin, status: "active" })],
      },
      `${PATH}?status=pending&page=2`,
    );
    await userEvent.click(button(approve));
    await userEvent.click(button("승인"));
    await screen.findByText("회원 5");
    expect(router.state.location.search).toBe("?status=pending");
    expect(router.state.historyAction).toBe("REPLACE");
    expect(screen.getByText(/가입을 승인했습니다\./).parentElement).toHaveFocus();
  });

  it("없는 회원이면 닫고 알린다", async () => {
    await openTable({ [patchOf(jimin)]: [() => errorResponse(404, "NOT_FOUND")] });
    await userEvent.click(button(approve));
    await userEvent.click(button("승인"));
    expect(await screen.findByText("찾을 수 없는 회원입니다.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("마지막 관리자라서 거절되면 오류 번호 없이 대화 상자에 알린다", async () => {
    await openTable({ [patchOf(sua)]: [() => errorResponse(409, "LAST_ADMIN")] });
    await userEvent.click(button("이수아(sua@example.com) 정지"));
    await userEvent.click(button("정지"));
    const alert = await within(screen.getByRole("dialog")).findByRole("alert");
    expect(alert).toHaveTextContent(/^LAST_ADMIN 문구$/);
  });

  describe("응답을 잃으면 이메일로 다시 찾아 ID를 비교한다", () => {
    const lose = async (answer: () => Response | Promise<Response>) => {
      await openTable({ [patchOf(jimin)]: [offline], [searchOf(jimin.email)]: [answer] });
      await userEvent.click(button(approve));
      await userEvent.click(button("승인"));
    };
    const unsure = "상태가 이미 바뀌었을 수 있습니다. 목록에서 확인해 주세요.";

    it("바뀌었으면 성공으로 처리한다", async () => {
      await lose(page([{ ...sua, status: "active" }, { ...jimin, status: "active" }]));
      expect(await screen.findByText(/가입을 승인했습니다\./)).toBeInTheDocument();
    });

    it("그대로면 오류를 보여 준다", async () => {
      await lose(page([jimin]));
      expect(await screen.findByRole("alert")).toHaveTextContent("서버에 연결하지 못했습니다.");
      expect(screen.queryByText(unsure)).not.toBeInTheDocument();
    });

    it.each([
      ["확인도 실패", offline],
      ["다른 회원만 찾음", page([{ ...jimin, id: "other", status: "active" }])],
    ])("%s하면 바뀌었을 수 있다고 알린다", async (_name, answer) => {
      await lose(answer);
      expect(await screen.findByRole("alert")).toHaveTextContent(unsure);
    });
  });

  it("관리자가 다른 사람으로 바뀌었으면 보내지 않는다", async () => {
    const { calls } = await openTable({
      "GET /api/me": [signedIn, signedIn, () => Response.json({ ...me, id: "other" })],
    });
    await userEvent.click(button(approve));
    await userEvent.click(button("승인"));
    await heading("이 페이지를 볼 권한이 없습니다");
    expect(sent(calls, "PATCH")).toEqual([]);
  });

  it("정지를 바꾸면 프로그램 목록도 다시 부르게 한다", async () => {
    const { queryClient } = await openTable({
      [patchOf(sua)]: [saved({ ...sua, status: "suspended" })],
      "GET /api/programs": [() => listResponse([programItem])],
    });
    queryClient.setQueryData(["programs", "list", "all", ""], {});
    await userEvent.click(button("이수아(sua@example.com) 정지"));
    await userEvent.click(button("정지"));
    await screen.findByText(/을 정지했습니다\./);
    expect(queryClient.getQueryState(["programs", "list", "all", ""])?.isInvalidated).toBe(true);
  });
});

describe("재설정 링크", () => {
  const TOKEN = "q3V-secret";
  const url = `https://portal.example.com/reset-password#token=${TOKEN}`;
  const created = () =>
    Response.json({ url, expires_at: "2026-12-27T10:45:00.000Z" }, { status: 201 });
  const OPEN = "이수아(sua@example.com) 재설정 링크";

  async function make(answers: Parameters<typeof stubApi>[0] = { [linkOf(sua)]: [created] }) {
    const app = await openTable(answers);
    await userEvent.click(button(OPEN));
    await userEvent.click(button("링크 만들기"));
    return app;
  }

  it("만든 링크를 보여 주고, 닫으면 어디에도 남기지 않는다", async () => {
    const { queryClient, router } = await make();
    const title = await screen.findByRole("heading", { name: "재설정 링크를 만들었습니다" });
    expect(title).toHaveFocus();
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("이수아 · sua@example.com");
    expect(dialog).toHaveTextContent("2026년 12월 27일 오후 7:45까지 한 번만 쓸 수 있습니다.");
    expect(within(dialog).queryByRole("link")).not.toBeInTheDocument();
    // 복사 기능이 없는 환경이다. 이때도 입력란에서 직접 복사할 수 있어야 한다.
    expect(screen.queryByRole("button", { name: "링크 복사" })).not.toBeInTheDocument();

    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "재설정 링크" });
    expect(input).toHaveValue(url);
    expect(input).toHaveAttribute("readonly");
    act(() => input.focus());
    expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe(url);

    const everywhere = () =>
      JSON.stringify([
        queryClient.getQueryCache().getAll().map(({ state }) => state),
        queryClient.getMutationCache().getAll().map(({ state }) => state),
        router.state.location,
        { ...localStorage },
        { ...sessionStorage },
      ]);
    expect(everywhere()).not.toContain(TOKEN);
    await userEvent.keyboard("{Escape}");
    expect(button(OPEN)).toHaveFocus();
    expect(document.body.innerHTML).not.toContain(TOKEN);
    expect(everywhere()).not.toContain(TOKEN);
  });

  it("복사한 결과를 알린다", async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error());
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    onTestFinished(() => void Reflect.deleteProperty(navigator, "clipboard"));
    await make();
    await screen.findByRole("textbox", { name: "재설정 링크" });
    await userEvent.click(button("링크 복사"));
    expect(await screen.findByText("복사했습니다.")).toHaveAttribute("role", "status");
    expect(writeText).toHaveBeenCalledWith(url);
    await userEvent.click(button("링크 복사"));
    expect(
      await screen.findByText("복사하지 못했습니다. 링크를 골라 직접 복사해 주세요."),
    ).toBeInTheDocument();
  });

  it("메일 서버가 있으면 확인 창에 알린다", async () => {
    await make({ [linkOf(sua)]: [() => errorResponse(409, "MAIL_CONFIGURED")] });
    expect(await screen.findByRole("alert")).toHaveTextContent(/^MAIL_CONFIGURED 문구$/);
  });

  it("응답을 잃으면 다시 만들 수 있다고 알린다", async () => {
    await make({ [linkOf(sua)]: [offline, created] });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "다시 만들면 앞의 링크는 무효가 됩니다.",
    );
    await userEvent.click(button("링크 만들기"));
    await screen.findByRole("heading", { name: "재설정 링크를 만들었습니다" });
  });

  it("없는 회원이면 닫고 알린다", async () => {
    await make({ [linkOf(sua)]: [() => errorResponse(404, "NOT_FOUND")] });
    expect(await screen.findByText("찾을 수 없는 회원입니다.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("기다리는 동안 다른 사람으로 바뀌었으면 링크를 버린다", async () => {
    let answer!: (response: Response) => void;
    let current: typeof admin = admin;
    const { queryClient } = await make({
      "GET /api/me": [() => Response.json(current)],
      [linkOf(sua)]: [() => new Promise<Response>((resolve) => (answer = resolve))],
    });
    await waitFor(() => expect(answer).toBeDefined());
    current = { ...admin, id: "other" };
    await act(() => queryClient.refetchQueries({ queryKey: ["me"] }));
    await act(async () => answer(created()));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(document.body.innerHTML).not.toContain(TOKEN);
  });
});
