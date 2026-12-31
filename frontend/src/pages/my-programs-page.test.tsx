import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";

import type { ProgramItem } from "../features/programs/program";
import {
  errorResponse,
  listResponse,
  member,
  preloadPages,
  program,
  programItem,
  renderApp,
  stubApi,
} from "../test-utils";

beforeAll(() => preloadPages());

const PATH = "/my/programs";
const LIST = "GET /api/me/programs";
const MB = 1024 ** 2;
const signedIn = () => Response.json(member);
const signedOut = () => errorResponse(401, "UNAUTHENTICATED");
const list =
  (items: ProgramItem[], overrides?: Parameters<typeof listResponse>[1]) => () =>
    listResponse(items, overrides);
const item = (number: number, overrides: Partial<ProgramItem> = {}): ProgramItem => ({
  ...programItem,
  id: `0193f5a0-2222-7000-8000-00000000000${number}`,
  name: `도구 ${number}`,
  ...overrides,
});

const heading = (name: string) => screen.findByRole("heading", { level: 1, name });
const cards = () => screen.findByRole("list", { name: "프로그램" });
const result = (text: string) =>
  waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(text));

function open(path = PATH, answers: Parameters<typeof stubApi>[0] = {}) {
  const stub = stubApi({ "GET /api/me": [signedIn], ...answers });
  const app = renderApp(path);
  const listed = () => stub.calls.map(([url]) => url).filter((url) => /programs/.test(url));
  return { ...stub, ...app, listed };
}

describe("내 프로그램", () => {
  it("공개 범위와 관계없이 보여 주고, 등록자 대신 수정 링크를 둔다", async () => {
    const { listed } = open(PATH, {
      [LIST]: [
        list([
          item(1, { visibility: "private" }),
          item(2, { visibility: "members" }),
          item(3, { visibility: "public" }),
        ]),
      ],
    });
    await result("프로그램 3개");
    expect(listed()).toEqual(["/api/me/programs"]);

    const all = within(await cards())
      .getAllByRole("listitem")
      .filter((element) => within(element).queryByRole("heading"));
    expect(all.map((card) => card.textContent)).toEqual([
      expect.stringMatching(/도구 1.*비공개2026년 12월 25일 수정수정$/),
      expect.stringMatching(/도구 2.*회원 공개2026년 12월 25일 수정수정$/),
      expect.stringMatching(/도구 3.*전체 공개2026년 12월 25일 수정수정$/),
    ]);
    expect(await cards()).not.toHaveTextContent("등록자");
    // 초점 순서는 이름, 태그, 수정이다.
    const links = within(all[0]!).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      `/programs/${item(1).id}`,
      `${PATH}?${new URLSearchParams({ tag: "사진" })}`,
      `${PATH}?${new URLSearchParams({ tag: "정리" })}`,
      `/programs/${item(1).id}/edit`,
    ]);
    expect(links.at(-1)).toHaveAccessibleName("도구 1 수정");
  });

  it("통계를 한 줄로 보여 주고, 받은 적이 없는 다운로드와 별은 두지 않는다", async () => {
    open(PATH, {
      [LIST]: [
        list([
          item(1, { stats: { view_count: 1280, download_count: 17, favorite_count: 5 } }),
          item(2, { stats: { view_count: 0, download_count: 0, favorite_count: 0 } }),
        ]),
      ],
    });
    expect(await screen.findByText("조회 1,280 · 다운로드 17 · 즐겨찾기 5")).toBeInTheDocument();
    expect(screen.getByText("조회 0 · 즐겨찾기 0")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /즐겨찾기/ })).not.toBeInTheDocument();
  });

  it("메뉴에서 열고 현재 메뉴로 표시한다", async () => {
    open("/");
    await heading("프로그램");
    const menus = screen.getAllByRole("navigation", { name: "주 메뉴" });
    const links = (menu: HTMLElement) =>
      within(menu)
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]);
    expect(links(menus[0]!)).toEqual([
      ["프로그램", "/"],
      ["즐겨찾기", "/my/favorites"],
      ["내 프로그램", PATH],
      ["의견함", "/my/feedback"],
      ["내 설정", "/my/settings"],
    ]);
    // 좁은 화면의 탭에는 즐겨찾기를 두지 않는다.
    expect(links(menus[1]!)).toEqual([
      ["프로그램", "/"],
      ["내 프로그램", PATH],
      ["의견함", "/my/feedback"],
      ["내 설정", "/my/settings"],
    ]);
    await userEvent.click(within(menus[0]!).getByRole("link", { name: "내 프로그램" }));
    expect(await heading("내 프로그램")).toHaveFocus();
    const current = within(menus[0]!).getAllByRole("link", { current: "page" });
    expect(current.map((link) => link.textContent)).toEqual(["내 프로그램"]);
  });

  it("공개 범위로 거르고, 조건 버튼으로 지운다", async () => {
    const { router, listed } = open(`${PATH}?type=local`, {
      [`${LIST}?type=local`]: [list([item(1), item(2)])],
      [`${LIST}?type=local&visibility=members`]: [list([item(2)])],
    });
    await result("프로그램 2개");
    const select = screen.getByRole("combobox", { name: "공개 범위" });
    expect(within(select).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "모든 공개 범위",
      "비공개",
      "회원 공개",
      "전체 공개",
    ]);
    await userEvent.selectOptions(select, "회원 공개");
    await result("프로그램 1개");
    expect(router.state.location.pathname).toBe(PATH);
    expect(router.state.location.search).toBe("?type=local&visibility=members");
    expect(screen.getByRole("button", { name: "필터 (2)" })).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: "공개 범위: 회원 공개 조건 지우기" }),
    );
    await result("프로그램 2개");
    expect(screen.getByRole("status")).toHaveFocus();
    expect(router.state.location.search).toBe("?type=local");
    expect(listed().every((url) => url.startsWith("/api/me/programs"))).toBe(true);
  });

  it("검색, 태그, 쪽 이동이 이 화면 안에서 움직인다", async () => {
    const tag = `${new URLSearchParams({ tag: "사진" })}`;
    const { router } = open(PATH, {
      [LIST]: [list([item(1)], { total: 30 })],
      [`${LIST}?${tag}`]: [list([item(2)], { total: 30 })],
      [`${LIST}?${tag}&page=2`]: [list([item(3)], { total: 30, page: 2 })],
      [`${LIST}?q=a&${tag}`]: [list([])],
    });
    await userEvent.click(within(await cards()).getByRole("link", { name: "사진" }));
    await screen.findByRole("link", { name: "도구 2" });
    await userEvent.click(screen.getByRole("link", { name: "다음" }));
    await screen.findByRole("link", { name: "도구 3" });
    expect(`${router.state.location.pathname}${router.state.location.search}`).toBe(
      `${PATH}?${tag}&page=2`,
    );
    await userEvent.type(screen.getByRole("searchbox"), "a{Enter}");
    await result("조건에 맞는 프로그램이 없습니다.");
    expect(`${router.state.location.pathname}${router.state.location.search}`).toBe(
      `${PATH}?q=a&${tag}`,
    );
  });

  it("하나도 없으면 등록하게 한다", async () => {
    open();
    await result("아직 등록한 프로그램이 없습니다.");
    const links = within(screen.getByRole("main")).getAllByRole("link", {
      name: "프로그램 등록",
    });
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/programs/new",
      "/programs/new",
    ]);
  });

  it("목록이 실패해도 저장 공간은 보여 준다", async () => {
    open(PATH, {
      "GET /api/me": [
        () =>
          Response.json({ ...member, storage: { ...member.storage, used_bytes: 640 * MB } }),
      ],
      [LIST]: [() => errorResponse(422, "VALIDATION_ERROR"), list([item(1)])],
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("VALIDATION_ERROR 문구");
    expect(screen.getByText("640MB / 2GB 사용")).toBeInTheDocument();
    expect(
      screen.getByText("남은 공간 1.4GB. 올린 이미지와 설치 파일의 합계입니다."),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await result("프로그램 1개");
  });

  it("열 때 저장 공간을 새로 받는다", async () => {
    let used_bytes = 0;
    const { router } = open("/my/settings", {
      "GET /api/me": [
        () => Response.json({ ...member, storage: { ...member.storage, used_bytes } }),
      ],
    });
    await heading("내 설정");
    used_bytes = 2 * MB;
    await act(() => router.navigate(PATH));
    expect(await screen.findByText("2MB / 2GB 사용")).toBeInTheDocument();
  });
});

describe("로그인", () => {
  it("방문자는 로그인 화면으로 보내고 조건을 기억한다", async () => {
    const { router, listed } = open(`${PATH}?visibility=private`, {
      "GET /api/me": [signedOut],
    });
    await heading("로그인");
    expect(router.state.location.search).toBe(
      `?${new URLSearchParams({ next: `${PATH}?visibility=private` })}`,
    );
    expect(listed()).toEqual([]);
  });

  it("보던 중에 끝났으면 로그인 화면으로 보내고 카드를 남기지 않는다", async () => {
    let expired = false;
    const { router } = open(PATH, {
      "GET /api/me": [() => (expired ? signedOut() : signedIn())],
      [LIST]: [list([item(1, { name: "길동의 비공개" })])],
      [`${LIST}?visibility=private`]: [signedOut],
    });
    await screen.findByText("길동의 비공개");
    expired = true;
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "공개 범위" }), "비공개");
    await screen.findByText("로그인이 끝났습니다. 다시 로그인해 주세요.");
    expect(router.state.location.pathname).toBe("/login");
    expect(document.body).not.toHaveTextContent("길동의 비공개");
  });

  it("다른 회원으로 바뀌면 이전 회원의 카드를 남기지 않는다", async () => {
    const other = { ...member, id: "0193f5a0-1111-7000-8000-000000000002", name: "김영희" };
    let current = member;
    const { queryClient } = open(PATH, {
      "GET /api/me": [() => Response.json(current)],
      [LIST]: [
        () =>
          listResponse([item(1, { name: current === member ? "길동의 비공개" : "영희의 것" })]),
      ],
    });
    await screen.findByText("길동의 비공개");
    current = other;
    await act(() => queryClient.refetchQueries({ queryKey: ["me"] }));
    await screen.findByText("영희의 것");
    expect(screen.queryByText("길동의 비공개")).not.toBeInTheDocument();
  });

  // 새 목록이 늦게 와도 그동안 이전 회원의 카드가 캐시에서 나오면 안 된다.
  const never = () => new Promise<Response>(() => {});
  const younghee = {
    ...member,
    id: "0193f5a0-1111-7000-8000-000000000002",
    name: "김영희",
    storage: { ...member.storage, used_bytes: 5 * MB },
  };

  it("끝난 뒤 다른 회원이 로그인하면 이전 회원의 목록을 캐시에서 꺼내지 않는다", async () => {
    let answer = signedIn;
    const { router } = open(PATH, {
      "GET /api/me": [() => answer()],
      "POST /api/auth/login": [() => Response.json(younghee)],
      [LIST]: [list([item(1, { name: "길동의 비공개" })]), never],
      [`${LIST}?visibility=private`]: [signedOut, never],
    });
    await screen.findByText("길동의 비공개");
    answer = signedOut;
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "공개 범위" }), "비공개");
    await heading("로그인");

    answer = () => Response.json(younghee);
    await userEvent.type(screen.getByLabelText("이메일"), "other@example.com");
    await userEvent.type(screen.getByLabelText("비밀번호"), "password-1234");
    await userEvent.click(screen.getByRole("button", { name: "로그인" }));
    expect(await screen.findByText("5MB / 2GB 사용")).toBeInTheDocument();
    expect(router.state.location.search).toBe("?visibility=private");
    expect(document.body).not.toHaveTextContent("길동의 비공개");

    // 이전 회원이 받아 두었던 바로 그 조건의 목록
    await act(() => router.navigate(PATH));
    expect(router.state.location.search).toBe("");
    expect(document.body).not.toHaveTextContent("길동의 비공개");
  });

  it("조건을 바꾸는 사이 회원이 바뀌면 자리를 채우던 카드도 지운다", async () => {
    let current = member;
    open(PATH, {
      "GET /api/me": [() => Response.json(current)],
      [LIST]: [list([item(1, { name: "길동의 비공개" })])],
      [`${LIST}?visibility=private`]: [never],
    });
    await screen.findByText("길동의 비공개");
    current = younghee;
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "공개 범위" }), "비공개");
    await screen.findByText("5MB / 2GB 사용");
    expect(document.body).not.toHaveTextContent("길동의 비공개");
  });
});

it("전체 목록에는 공개 범위 선택과 수정 링크가 없고 주소의 값도 보내지 않는다", async () => {
  const { listed } = open("/?visibility=private", {
    "GET /api/programs": [list([item(1)])],
  });
  await cards();
  expect(listed()).toEqual(["/api/programs"]);
  expect(screen.queryByRole("combobox", { name: "공개 범위" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "도구 1 수정" })).not.toBeInTheDocument();
});

it("삭제하고 돌아온 목록에 지운 카드를 다시 보여 주지 않는다", async () => {
  const user = userEvent.setup();
  const detail = `/api/programs/${program.id}`;
  open(PATH, {
    // 삭제 뒤의 목록은 늦게 온다.
    [LIST]: [list([item(1)]), () => new Promise<Response>(() => {})],
    [`GET ${detail}`]: [() => Response.json({ ...program, can_edit: true, is_owner: true })],
    [`DELETE ${detail}`]: [() => new Response(null, { status: 204 })],
  });
  await user.click(await screen.findByRole("link", { name: "도구 1" }));
  await user.click(await screen.findByRole("button", { name: "삭제" }));
  await user.click(await screen.findByRole("button", { name: "프로그램 삭제" }));
  await heading("내 프로그램");
  expect(screen.queryByRole("link", { name: "도구 1" })).not.toBeInTheDocument();
});
