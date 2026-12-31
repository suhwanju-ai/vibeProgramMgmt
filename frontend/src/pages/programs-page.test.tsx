import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { RouteObject } from "react-router";
import { beforeAll, describe, expect, it } from "vitest";

import { AppShell } from "../components/AppShell";
import type { ProgramItem } from "../features/programs/program";
import {
  errorResponse,
  listResponse,
  member,
  preloadPages,
  programItem,
  renderApp,
  stubApi,
} from "../test-utils";
import { ProgramsPage } from "./ProgramsPage";

beforeAll(() => preloadPages());

const LIST = "GET /api/programs";
const CATEGORY = "0193f5a0-3333-7000-8000-000000000001";
const signedIn = () => Response.json(member);
const signedOut = () => errorResponse(401, "UNAUTHENTICATED");
const failed = () => errorResponse(422, "VALIDATION_ERROR");
const list =
  (items: ProgramItem[], overrides?: Parameters<typeof listResponse>[1]) => () =>
    listResponse(items, overrides);
const item = (number: number, overrides: Partial<ProgramItem> = {}): ProgramItem => ({
  ...programItem,
  id: `0193f5a0-2222-7000-8000-00000000000${number}`,
  name: `도구 ${number}`,
  ...overrides,
});
const categories = () =>
  Response.json({ items: [{ id: CATEGORY, name: "유틸리티", sort_order: 10 }] });
const tagQuery = (...tags: string[]) => `?${new URLSearchParams(tags.map((tag) => ["tag", tag]))}`;

const cards = () => screen.findByRole("list", { name: "프로그램" });
const names = async () =>
  within(await cards())
    .getAllByRole("heading", { level: 2 })
    .map((heading) => heading.textContent);
/** 결과 수. 회원에게는 뒤에 즐겨찾기 결과를 읽어 주는 자리가 하나 더 있다. */
const resultLine = () => screen.getAllByRole("status")[0]!;
const result = (text: string) =>
  waitFor(() => expect(resultLine()).toHaveTextContent(text));
const searchInput = () => screen.getByRole("searchbox", { name: "이름 또는 한 줄 소개 검색" });
const button = (name: string) => screen.getByRole("button", { name });
const select = (name: string) => screen.getByRole("combobox", { name });

function open(
  path: string,
  answers: Parameters<typeof stubApi>[0] = {},
  routeObjects?: RouteObject[],
) {
  const stub = stubApi({
    "GET /api/me": [signedIn],
    "GET /api/categories": [categories],
    ...answers,
  });
  const app = renderApp(path, routeObjects);
  const listed = () => stub.calls.map(([url]) => url).filter((url) => /^\/api\/programs/.test(url));
  return { ...stub, ...app, listed };
}

/** 응답을 붙잡아 두었다가 `answer`로 보낸다. */
function held() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => (resolve = done));
  return {
    // 취소하고 다시 부른 요청도 같은 답을 읽을 수 있게 한다.
    wait: async () => (await promise).clone(),
    answer: (response: Response) => act(async () => resolve(response)),
  };
}

describe("카드", () => {
  it("회원에게 스펙의 순서대로 보여 주고, 상세 링크는 이름 하나다", async () => {
    open("/", {
      [LIST]: [
        list([
          item(1, { tags: ["가", "나", "다", "라", "마", "바"], icon_id: "icon-1" }),
          item(2, { visibility: "public", status: "stopped", type: "app" }),
        ]),
      ],
    });

    const [first, second] = within(await cards())
      .getAllByRole("listitem")
      .filter((element) => within(element).queryByRole("heading")) as [HTMLElement, HTMLElement];
    expect(first).toHaveTextContent(
      /^로컬 프로그램도구 1사진을 날짜별로 정리하는 도구가나다라외 2개운영 중비공개등록자 홍길동 · 2026년 12월 25일 수정$/,
    );
    expect(within(first).getAllByRole("link")[0]).toHaveAttribute(
      "href",
      `/programs/${item(1).id}`,
    );
    expect(first.querySelector("img")).toHaveAttribute("src", "/api/files/icon-1");
    expect(first.querySelector("img")).toHaveAttribute("loading", "lazy");
    expect(first.querySelector("img")).toHaveAttribute("alt", "");
    expect(second).toHaveTextContent(/^도앱도구 2.*중단전체 공개/);
    await result("프로그램 2개");
    expect(
      within(screen.getByRole("main")).getByRole("link", { name: "프로그램 등록" }),
    ).toHaveAttribute("href", "/programs/new");
  });

  it("아이콘을 불러오지 못하면 첫 글자를 보여 준다", async () => {
    open("/", { [LIST]: [list([item(1, { icon_id: "gone" })])] });
    const image = (await cards()).querySelector("img")!;
    fireEvent.error(image);
    expect((await cards()).querySelector("[aria-hidden]")).toHaveTextContent("도");
  });

  it("방문자에게는 공개 범위와 등록 버튼이 없고 안내가 있다", async () => {
    open("/", { "GET /api/me": [signedOut], [LIST]: [list([item(1, { visibility: "public" })])] });
    expect(await cards()).toHaveTextContent("등록자 홍길동");
    expect(screen.queryByText("전체 공개")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "프로그램 등록" })).not.toBeInTheDocument();
    expect(
      screen.getByText(/로그인하면 회원 공개 프로그램도 볼 수 있습니다\./),
    ).toBeInTheDocument();
  });

  it("태그를 누르면 조건에 더하고 결과 수로 옮긴다", async () => {
    const { router } = open("/?type=local&page=2", {
      [`${LIST}?type=local&page=2`]: [list([item(1)], { total: 30, page: 2 })],
      [`${LIST}?type=local&tag=%EC%82%AC%EC%A7%84`]: [list([item(1)])],
    });
    await userEvent.click(within(await cards()).getByRole("link", { name: "사진" }));
    await result("프로그램 1개");
    expect(router.state.location.search).toBe(`?type=local&${tagQuery("사진").slice(1)}`);
    expect(resultLine()).toHaveFocus();
  });

  it("태그가 이미 10개면 옮기지 않고 태그 입력란에서 알린다", async () => {
    const query = tagQuery(..."abcdefghij");
    const { router } = open(`/${query}`, { [LIST + query]: [list([item(1)])] });
    await userEvent.click(within(await cards()).getByRole("link", { name: "사진" }));
    const input = screen.getByRole("textbox", { name: "태그" });
    expect(input).toHaveFocus();
    expect(input).toHaveAccessibleDescription(/오류: 태그는 10개까지 고를 수 있습니다\./);
    expect(router.state.location.search).toBe(query);
  });
});

describe("검색", () => {
  it("입력이 멈추면 한 번 실행하고 주소 기록을 바꿔 쓰며 초점을 유지한다", async () => {
    const { router, listed } = open("/?page=2", {
      [`${LIST}?page=2`]: [list([item(1)], { total: 25, page: 2 })],
      [`${LIST}?q=ab`]: [list([item(2)])],
    });
    await cards();
    await userEvent.type(searchInput(), "ab ");
    await result("프로그램 1개");

    expect(router.state.location.search).toBe("?q=ab");
    expect(router.state.historyAction).toBe("REPLACE");
    expect(listed()).toEqual(["/api/programs?page=2", "/api/programs?q=ab"]);
    expect(searchInput()).toHaveFocus();
    // 주소에서는 뺀 공백을 입력란에서 지우지 않는다.
    expect(searchInput()).toHaveValue("ab ");
  });

  it("Enter는 바로 실행하고, 주소가 바뀌면 입력란도 따라간다", async () => {
    const { router } = open("/", {
      [LIST]: [list([item(1)])],
      [`${LIST}?q=a`]: [list([item(2)])],
    });
    await cards();
    await userEvent.type(searchInput(), "a{Enter}");
    expect(router.state.location.search).toBe("?q=a");

    await act(() => router.navigate("/"));
    expect(searchInput()).toHaveValue("");
  });

  it("한글을 조합하는 중에는 주소의 값으로 덮어쓰지 않는다", async () => {
    const { router } = open("/?q=a", {
      [LIST]: [list([item(1)])],
      [`${LIST}?q=a`]: [list([item(1)])],
      [`${LIST}?q=${encodeURIComponent("사")}`]: [list([])],
    });
    await cards();
    fireEvent.compositionStart(searchInput());
    fireEvent.change(searchInput(), { target: { value: "사" } });
    await act(() => router.navigate("/"));
    expect(searchInput()).toHaveValue("사");
    await waitFor(() => expect(router.state.location.search).toBe("?q=%EC%82%AC"));
  });

  it("100자를 넘으면 보내지 않고 알린다", async () => {
    const { listed } = open("/", { [LIST]: [list([item(1)])] });
    await cards();
    fireEvent.change(searchInput(), { target: { value: "가".repeat(101) } });
    await userEvent.type(searchInput(), "{Enter}");
    expect(searchInput()).toHaveAccessibleDescription("오류: 100자까지 입력할 수 있습니다.");
    expect(listed()).toEqual(["/api/programs"]);
  });

  it("검색하기 전에 카드를 누르면 상세로 가는 이동을 취소하지 않는다", async () => {
    let load!: (route: { Component: () => string }) => void;
    const file = new Promise<{ Component: () => string }>((resolve) => (load = resolve));
    const { router } = open("/", { [LIST]: [list([item(1)])] }, [
      {
        Component: AppShell,
        children: [
          { index: true, Component: ProgramsPage },
          { path: "programs/:id", lazy: () => file },
        ],
      },
    ]);
    await cards();
    await userEvent.type(searchInput(), "a");
    await userEvent.click(screen.getByRole("link", { name: "도구 1" }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    await act(async () => load({ Component: () => "상세 화면" }));
    expect(router.state.location.pathname).toBe(`/programs/${item(1).id}`);
  });
});

describe("조건", () => {
  it("함께 쓰고, 뒤로 가면 되돌아온다", async () => {
    const { router, listed } = open("/", {
      [LIST]: [list([item(1)])],
      [`${LIST}?type=app`]: [list([item(2)])],
      [`${LIST}?type=app&status=operating`]: [list([item(3)])],
      [`${LIST}?type=app&status=operating&category_id=${CATEGORY}`]: [list([item(4)])],
      [`${LIST}?type=app&status=operating&category_id=${CATEGORY}&sort=name`]: [list([item(5)])],
    });
    await cards();
    await screen.findByRole("option", { name: "유틸리티" });
    await userEvent.selectOptions(select("종류"), "앱");
    await userEvent.selectOptions(select("상태"), "운영 중");
    await userEvent.selectOptions(select("분류"), "유틸리티");
    await userEvent.selectOptions(select("정렬"), "이름순");
    await waitFor(async () => expect(await names()).toEqual(["도구 5"]));
    expect(listed()).toHaveLength(5);
    expect(button("필터 (3)")).toHaveAttribute("aria-expanded", "false");

    await act(() => router.navigate(-1));
    await waitFor(async () => expect(await names()).toEqual(["도구 4"]));
    expect(select("정렬")).toHaveValue("updated");
  });

  it("검색이 화면에 반영되기 전에 다른 조건을 바꿔도 둘 다 남는다", async () => {
    const { router } = open("/", {
      [LIST]: [list([item(1)])],
      [`${LIST}?q=a&type=app`]: [list([item(2)])],
    });
    await cards();
    fireEvent.change(searchInput(), { target: { value: "a" } });
    act(() => {
      fireEvent.submit(screen.getByRole("search"));
      fireEvent.change(select("종류"), { target: { value: "app" } });
    });
    expect(router.state.location.search).toBe("?q=a&type=app");
    await waitFor(async () => expect(await names()).toEqual(["도구 2"]));
    expect(searchInput()).toHaveValue("a");
  });

  it("태그를 입력해 더하고, 조합 중의 Enter는 무시한다", async () => {
    const { router } = open("/", {
      [LIST]: [list([item(1)])],
      [LIST + tagQuery("사진")]: [list([item(1)])],
      [LIST + tagQuery("사진", "정리")]: [list([item(1)])],
    });
    await cards();
    const input = screen.getByRole("textbox", { name: "태그" });
    await userEvent.type(input, "사진");
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(router.state.location.search).toBe("");
    await userEvent.keyboard("{Enter}");
    expect(router.state.location.search).toBe(tagQuery("사진"));
    expect(input).toHaveValue("");
    await userEvent.type(input, "정리");
    await userEvent.click(button("태그 추가"));
    expect(router.state.location.search).toBe(tagQuery("사진", "정리"));
  });

  it("지우면 다음 조건으로, 마지막이면 결과 수로 초점을 옮긴다", async () => {
    const { router } = open("/?type=app&status=stopped", {
      [LIST]: [list([item(1)])],
      [`${LIST}?type=app&status=stopped`]: [list([])],
      [`${LIST}?status=stopped`]: [list([item(1)])],
    });
    await screen.findByText("조건에 맞는 프로그램이 없습니다.");
    await userEvent.click(button("종류: 앱 조건 지우기"));
    expect(button("상태: 중단 조건 지우기")).toHaveFocus();
    await userEvent.click(button("상태: 중단 조건 지우기"));
    expect(resultLine()).toHaveFocus();
    expect(router.state.location.search).toBe("");
    expect(screen.queryByRole("button", { name: "조건 모두 지우기" })).not.toBeInTheDocument();
  });

  it("모두 지우면 검색어도 지우고 정렬은 남긴다", async () => {
    const { router } = open("/?q=a&type=app&sort=name", {
      [`${LIST}?q=a&type=app&sort=name`]: [list([item(1)])],
      [`${LIST}?sort=name`]: [list([item(1)])],
    });
    await cards();
    await userEvent.click(button("조건 모두 지우기"));
    expect(router.state.location.search).toBe("?sort=name");
    expect(searchInput()).toHaveValue("");
  });

  it("지워진 분류는 알 수 없음으로 보여 주고 지울 수 있다", async () => {
    const gone = CATEGORY.replace(/1$/, "9");
    const { router } = open(`/?category_id=${gone}`, {
      [LIST]: [list([item(1)])],
      [`${LIST}?category_id=${gone}`]: [list([])],
    });
    await userEvent.click(
      await screen.findByRole("button", { name: "분류: 알 수 없음 조건 지우기" }),
    );
    expect(router.state.location.search).toBe("");
  });

  it("분류를 받지 못해도 나머지는 쓸 수 있고, 다시 시도한다", async () => {
    open("/", { [LIST]: [list([item(1)])], "GET /api/categories": [failed, categories] });
    await screen.findByText("분류를 불러오지 못했습니다.");
    await cards();
    expect(select("종류")).toBeEnabled();
    await userEvent.click(button("다시 시도: 분류"));
    await waitFor(() => expect(select("분류")).toHaveFocus());
    expect(await screen.findByRole("option", { name: "유틸리티" })).toBeInTheDocument();
  });

  it("틀린 주소 값은 서버에 보내지 않는다", async () => {
    const { listed } = open("/?type=abc&page=0&status=stopped", {
      [`${LIST}?status=stopped`]: [list([item(1)])],
    });
    await cards();
    expect(listed()).toEqual(["/api/programs?status=stopped"]);
  });
});

describe("쪽 이동", () => {
  it("조건을 남긴 링크이고, 옮기면 결과 수로 초점을 옮긴다", async () => {
    const { router } = open("/?type=local&page=2", {
      [`${LIST}?type=local&page=2`]: [list([item(1)], { total: 60, page: 2 })],
      [`${LIST}?type=local`]: [list([item(2)], { total: 60 })],
    });
    await cards();
    const nav = within(screen.getByRole("navigation", { name: "쪽 이동" }));
    expect(nav.getByRole("link", { name: "2" })).toHaveAttribute("aria-current", "page");
    expect(nav.getByText("2 / 3쪽")).toBeInTheDocument();
    expect(nav.getByRole("link", { name: "다음" })).toHaveAttribute(
      "href",
      "/?type=local&page=3",
    );
    await userEvent.click(nav.getByRole("link", { name: "이전" }));
    expect(resultLine()).toHaveFocus();
    await waitFor(async () => expect(await names()).toEqual(["도구 2"]));
    expect(router.state.location.search).toBe("?type=local");
  });

  it("한 쪽뿐이면 숨기고, 빈 쪽이면 첫 쪽으로 보낸다", async () => {
    const { router } = open("/?page=9", {
      [`${LIST}?page=9`]: [list([], { total: 3, page: 9 })],
      [LIST]: [list([item(1), item(2), item(3)])],
    });
    await result("이 쪽에는 프로그램이 없습니다.");
    await userEvent.click(screen.getByRole("link", { name: "첫 쪽으로" }));
    await result("프로그램 3개");
    expect(router.state.location.search).toBe("");
    expect(screen.queryByRole("navigation", { name: "쪽 이동" })).not.toBeInTheDocument();
  });
});

describe("상태", () => {
  it("처음에는 자리만 두고 늦으면 알린다", async () => {
    const first = held();
    open("/", { [LIST]: [first.wait] });
    await screen.findByRole("heading", { level: 1, name: "프로그램" });
    expect(resultLine()).toBeEmptyDOMElement();
    await result("불러오는 중…");
    await first.answer(listResponse([item(1)]));
    await result("프로그램 1개");
  });

  it("조건을 바꾸는 동안 이전 카드를 두고 바쁘다고 표시한다", async () => {
    const next = held();
    open("/", { [LIST]: [list([item(1)])], [`${LIST}?type=app`]: [next.wait] });
    await cards();
    await userEvent.selectOptions(select("종류"), "앱");
    expect(await names()).toEqual(["도구 1"]);
    expect((await cards()).parentElement).toHaveAttribute("aria-busy", "true");
    await result("불러오는 중…");
    await next.answer(listResponse([item(2)]));
    expect(await names()).toEqual(["도구 2"]);
    expect((await cards()).parentElement).toHaveAttribute("aria-busy", "false");
  });

  it.each([
    ["회원", signedIn, "아직 등록된 프로그램이 없습니다.", "프로그램 등록", "/programs/new"],
    ["방문자", signedOut, "공개된 프로그램이 없습니다.", "로그인", "/login"],
  ])("%s에게 빈 목록을 알린다", async (_who, me, text, action, href) => {
    open("/", { "GET /api/me": [me] });
    await result(text);
    const links = screen.getAllByRole("link", { name: action });
    expect(links.at(-1)).toHaveAttribute("href", href);
    expect(screen.getByRole("main")).toContainElement(links.at(-1)!);
  });

  it("실패하면 그 자리에서 알리고, 조건을 남기고 다시 시도한다", async () => {
    open("/?type=app", {
      [`${LIST}?type=app`]: [failed, list([item(1)])],
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("VALIDATION_ERROR 문구");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("프로그램");
    expect(select("종류")).toHaveValue("app");
    await userEvent.click(button("다시 시도"));
    await result("프로그램 1개");
    expect(resultLine()).toHaveFocus();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("로그인한 사람이 바뀌면", () => {
  const other = { ...member, id: "0193f5a0-1111-7000-8000-000000000002", name: "김영희" };
  const secret = item(1, { name: "길동의 비공개" });
  const recheck = ({ queryClient }: ReturnType<typeof renderApp>) =>
    act(() => queryClient.refetchQueries({ queryKey: ["me"] }));

  it.each([
    ["다른 회원", signedIn, other],
    ["로그인한 방문자", signedOut, member],
  ])("%s에게 이전 목록과 입력하던 글을 남기지 않는다", async (_who, before, after) => {
    const next = held();
    let changed = false;
    const app = open("/", {
      "GET /api/me": [() => (changed ? Response.json(after) : before())],
      [LIST]: [list([secret]), next.wait],
    });
    await screen.findByText("길동의 비공개");
    await userEvent.type(screen.getByRole("textbox", { name: "태그" }), "쓰던 글");
    changed = true;
    await recheck(app);

    await screen.findByText(after.name);
    expect(screen.queryByText("길동의 비공개")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "태그" })).toHaveValue("");
    await next.answer(listResponse([item(2)]));
    expect(await names()).toEqual(["도구 2"]);
  });

  it("보던 회원의 로그인이 끝나면 로그인 화면으로 보내고 조건을 기억한다", async () => {
    let expired = false;
    const app = open("/?type=local", {
      "GET /api/me": [() => (expired ? signedOut() : signedIn())],
      [`${LIST}?type=local`]: [list([secret]), list([])],
    });
    await screen.findByText("길동의 비공개");
    expired = true;
    await recheck(app);

    await screen.findByText("로그인이 끝났습니다. 다시 로그인해 주세요.");
    expect(app.router.state.location.search).toBe("?next=%2F%3Ftype%3Dlocal");
    expect(document.body).not.toHaveTextContent("길동의 비공개");
    const cache = JSON.stringify(app.queryClient.getQueriesData({ queryKey: ["programs"] }));
    expect(cache).not.toContain("길동의 비공개");
  });

  it("목록을 연 채 로그인이 끝나면, 조건을 바꿀 때 알아채고 새 조건을 기억한다", async () => {
    let expired = false;
    const { router } = open("/", {
      "GET /api/me": [() => (expired ? signedOut() : signedIn())],
      [LIST]: [list([secret])],
      [`${LIST}?type=app`]: [list([])],
    });
    await screen.findByText("길동의 비공개");
    expired = true;
    await userEvent.selectOptions(select("종류"), "앱");

    await screen.findByText("로그인이 끝났습니다. 다시 로그인해 주세요.");
    expect(router.state.location.search).toBe("?next=%2F%3Ftype%3Dapp");
  });

  it("조건을 바꿀 때 로그인 확인이 늦거나 실패해도 목록은 바로 나온다", async () => {
    const slow = held();
    const { counts, queryClient } = open("/", {
      "GET /api/me": [signedIn, signedIn, slow.wait],
      [LIST]: [list([item(1)])],
      [`${LIST}?type=app`]: [list([item(2)])],
    });
    await cards();
    await waitFor(() => expect(counts["GET /api/me"]).toBe(2));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    await userEvent.selectOptions(select("종류"), "앱");
    await waitFor(async () => expect(await names()).toEqual(["도구 2"]));
    expect(counts["GET /api/me"]).toBe(3);

    await slow.answer(failed());
    expect(await names()).toEqual(["도구 2"]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("방문자가 조건을 바꾸면 로그인을 다시 확인하지 않고 결과만 보여 준다", async () => {
    const { counts, router } = open("/", {
      "GET /api/me": [signedOut],
      [LIST]: [list([item(1)])],
      [`${LIST}?type=app`]: [list([item(2)])],
    });
    await cards();
    await userEvent.selectOptions(select("종류"), "앱");
    await waitFor(async () => expect(await names()).toEqual(["도구 2"]));
    expect(counts["GET /api/me"]).toBe(1);
    expect(router.state.location.pathname).toBe("/");
  });

  it("열 때마다 로그인이 끝나지 않았는지 확인한다", async () => {
    const { router } = open("/my/settings", { "GET /api/me": [signedIn, signedOut] });
    await screen.findByRole("heading", { level: 1, name: "내 설정" });
    await act(() => router.navigate("/"));
    expect(await screen.findByRole("heading", { level: 1, name: "로그인" })).toBeInTheDocument();
  });
});
