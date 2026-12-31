import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";

import type { Program, ProgramItem } from "../features/programs/program";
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

const PATH = "/my/favorites";
const LIST = "GET /api/me/favorites";
const DETAIL = `/programs/${program.id}`;
const FAVORITE = `/api${DETAIL}/favorite`;
const FAILED = "즐겨찾기를 바꾸지 못했습니다. 다시 시도해 주세요.";
const stats = { view_count: 1280, download_count: 17, favorite_count: 5 };

const signedIn = () => Response.json(member);
const done = () => new Response(null, { status: 204 });
const gone = () => errorResponse(404, "NOT_FOUND");
const item = (number: number, overrides: Partial<ProgramItem> = {}): ProgramItem => ({
  ...programItem,
  id: `0193f5a0-2222-7000-8000-00000000000${number}`,
  name: `도구 ${number}`,
  is_favorite: true,
  ...overrides,
});
const list =
  (items: ProgramItem[], overrides?: Parameters<typeof listResponse>[1]) => () =>
    listResponse(items, overrides);
const favoriteOf = (number: number) => `/api/programs/${item(number).id}/favorite`;

/** 답을 붙잡아 두었다가 보낸다. */
function held() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((settle) => (resolve = settle));
  return {
    wait: async () => (await promise).clone(),
    answer: (response: Response) => act(async () => resolve(response)),
  };
}

function open(path: string, answers: Parameters<typeof stubApi>[0] = {}) {
  const stub = stubApi({ "GET /api/me": [signedIn], ...answers });
  const app = renderApp(path);
  const sent = () =>
    stub.calls
      .filter(([url]) => url.endsWith("/favorite"))
      .map(([url, init]) => `${init?.method} ${url}`);
  return { ...stub, ...app, sent };
}
const star = (name: string) => screen.findByRole("button", { name: `${name} 즐겨찾기` });
const pressed = (value: boolean) => ["aria-pressed", String(value)] as const;
const result = (text: string) =>
  waitFor(() => expect(screen.getAllByRole("status")[0]).toHaveTextContent(text));
const announced = (text: string) =>
  waitFor(() => expect(screen.getAllByRole("status").at(-1)).toHaveTextContent(text));

describe("카드의 별", () => {
  it("키보드로 켜고 끄며 상세로 가지 않는다. 답이 오기 전에는 다시 보내지 않는다", async () => {
    const adding = held();
    const { sent, router } = open("/", {
      "GET /api/programs": [list([item(1, { is_favorite: false })])],
      [`PUT ${favoriteOf(1)}`]: [adding.wait],
      [`DELETE ${favoriteOf(1)}`]: [done],
    });
    const button = await star("도구 1");
    expect(button).toHaveAttribute(...pressed(false));
    // Tab 순서는 별, 이름이다.
    button.focus();
    await userEvent.tab();
    expect(screen.getByRole("link", { name: "도구 1" })).toHaveFocus();
    await userEvent.tab({ shift: true });

    await userEvent.keyboard(" ");
    await waitFor(() => expect(button).toHaveAttribute(...pressed(true)));
    expect(button).toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard(" ");
    await waitFor(() => expect(sent()).toHaveLength(1));
    await adding.answer(done());
    await announced("즐겨찾기에 추가했습니다.");
    expect(button).toHaveAttribute(...pressed(true));
    expect(button).toHaveFocus();

    await userEvent.keyboard(" ");
    await announced("즐겨찾기에서 뺐습니다.");
    expect(button).toHaveAttribute(...pressed(false));
    expect(sent()).toEqual([`PUT ${favoriteOf(1)}`, `DELETE ${favoriteOf(1)}`]);
    expect(router.state.location.pathname).toBe("/");
  });

  it("실패하면 되돌리고 이유를 알리며, 다시 누르면 지운다", async () => {
    open("/", {
      "GET /api/programs": [list([item(1, { is_favorite: false })])],
      [`PUT ${favoriteOf(1)}`]: [() => errorResponse(500, "INTERNAL_ERROR"), done],
    });
    const button = await star("도구 1");
    await userEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent(FAILED);
    expect(button).toHaveAttribute(...pressed(false));
    expect(button).toHaveFocus();
    await userEvent.click(button);
    await announced("즐겨찾기에 추가했습니다.");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("볼 수 없게 됐으면 목록을 다시 부르고, 사라진 카드 대신 결과 수로 초점을 옮긴다", async () => {
    open("/", {
      "GET /api/programs": [
        list([item(1, { is_favorite: false }), item(2)]),
        list([item(2)]),
      ],
      [`PUT ${favoriteOf(1)}`]: [gone],
    });
    await userEvent.click(await star("도구 1"));
    expect(await screen.findByRole("alert")).toHaveTextContent("볼 수 없는 프로그램입니다.");
    await result("프로그램 1개");
    expect(screen.queryByText("도구 1")).not.toBeInTheDocument();
    expect(screen.getAllByRole("status")[0]).toHaveFocus();
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("바꾸기 전에 시작한 조회가 늦게 와도 옛 값으로 되돌리지 않는다", async () => {
    const stale = held();
    const { queryClient, counts } = open("/", {
      "GET /api/programs": [
        list([item(1, { is_favorite: false })]),
        stale.wait,
        list([item(1, { is_favorite: true })]),
      ],
      [`PUT ${favoriteOf(1)}`]: [done],
    });
    const button = await star("도구 1");
    act(() => void queryClient.invalidateQueries({ queryKey: ["programs", "list"] }));
    await waitFor(() => expect(counts["GET /api/programs"]).toBe(2));
    await userEvent.click(button);
    await announced("즐겨찾기에 추가했습니다.");
    await stale.answer(listResponse([item(1, { is_favorite: false })]));
    await waitFor(() => expect(counts["GET /api/programs"]).toBe(3));
    expect(button).toHaveAttribute(...pressed(true));
  });

  it("다른 창에서 회원이 바뀌었으면 보내지 않는다", async () => {
    const other = { ...member, id: "0193f5a0-1111-7000-8000-000000000002", name: "김영희" };
    let current = member;
    const { sent } = open("/", {
      "GET /api/me": [() => Response.json(current)],
      "GET /api/programs": [list([item(1, { is_favorite: false })])],
    });
    const button = await star("도구 1");
    current = other;
    await userEvent.click(button);
    await screen.findAllByText("김영희");
    expect(sent()).toEqual([]);
  });

  it("방문자에게는 별과 즐겨찾기 링크가 없다", async () => {
    open("/", {
      "GET /api/me": [() => errorResponse(401, "UNAUTHENTICATED")],
      "GET /api/programs": [list([item(1, { is_favorite: false })])],
    });
    await screen.findByRole("link", { name: "도구 1" });
    expect(screen.queryByRole("button", { name: /즐겨찾기/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "즐겨찾기" })).not.toBeInTheDocument();
  });
});

describe("즐겨찾기 화면", () => {
  it("좁은 화면의 링크로 열고, 태그는 전체 목록으로 간다", async () => {
    open("/", { [LIST]: [list([item(1), item(2)])] });
    await screen.findByText("아직 등록된 프로그램이 없습니다.");
    await userEvent.click(
      within(screen.getByRole("main")).getByRole("link", { name: "즐겨찾기" }),
    );
    expect(await screen.findByRole("heading", { level: 1, name: "즐겨찾기" })).toHaveFocus();
    await result("프로그램 2개");
    expect(screen.getAllByRole("link", { name: "사진" })[0]).toHaveAttribute(
      "href",
      `/?${new URLSearchParams({ tag: "사진" })}`,
    );
  });

  it("끈 카드는 남아 다시 켤 수 있고 수에서만 빠진다. 새로 받으면 사라진다", async () => {
    const { queryClient } = open(PATH, {
      [LIST]: [list([item(1), item(2)]), list([item(2)])],
      [`PUT ${favoriteOf(1)}`]: [done],
      [`DELETE ${favoriteOf(1)}`]: [done],
    });
    const button = await star("도구 1");
    await userEvent.click(button);
    await announced("즐겨찾기에서 뺐습니다.");
    await result("프로그램 1개");
    expect(button).toHaveAttribute(...pressed(false));
    expect(button).toHaveFocus();
    await userEvent.click(button);
    await result("프로그램 2개");
    await userEvent.click(button);
    await result("프로그램 1개");

    await act(() => queryClient.refetchQueries({ queryKey: ["programs", "list"] }));
    await waitFor(() => expect(screen.queryByText("도구 1")).not.toBeInTheDocument());
    expect(screen.getAllByRole("status")[0]).toHaveFocus();
  });

  it("마지막 쪽이 비면 앞쪽으로 옮긴다", async () => {
    const { queryClient, router } = open(`${PATH}?page=2`, {
      [`${LIST}?page=2`]: [
        list([item(9)], { total: 25, page: 2 }),
        list([], { total: 24, page: 2 }),
      ],
      [LIST]: [list([item(1)], { total: 24 })],
      [`DELETE ${favoriteOf(9)}`]: [done],
    });
    await userEvent.click(await star("도구 9"));
    await result("프로그램 24개");
    await act(() => queryClient.refetchQueries({ queryKey: ["programs", "list"] }));
    await star("도구 1");
    expect(router.state.location.search).toBe("");
  });

  it("없으면 모으는 방법을 알리고, 주소로 연 빈 쪽은 첫 쪽으로 보낸다", async () => {
    const { router } = open(`${PATH}?page=3`, {
      [`${LIST}?page=3`]: [list([], { total: 1, page: 3 })],
      [LIST]: [list([])],
    });
    await result("이 쪽에는 프로그램이 없습니다.");
    await userEvent.click(screen.getByRole("link", { name: "첫 쪽으로" }));
    await result("즐겨찾기한 프로그램이 없습니다.");
    expect(router.state.location.search).toBe("");
    expect(screen.getByText("프로그램 카드의 별을 누르면 여기에 모입니다.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "프로그램 둘러보기" })).toHaveAttribute("href", "/");
  });

  it("실패하면 그 자리에서 다시 시도한다", async () => {
    open(PATH, { [LIST]: [() => errorResponse(422, "VALIDATION_ERROR"), list([item(1)])] });
    await userEvent.click(await screen.findByRole("button", { name: "다시 시도" }));
    await result("프로그램 1개");
  });

  it("방문자는 로그인으로 보낸다", async () => {
    const { router } = open(PATH, { "GET /api/me": [() => errorResponse(401, "UNAUTHENTICATED")] });
    await screen.findByRole("heading", { level: 1, name: "로그인" });
    expect(router.state.location.search).toBe(`?${new URLSearchParams({ next: PATH })}`);
  });
});

describe("상세", () => {
  const detail = (overrides: Partial<Program> = {}) => () =>
    Response.json({ ...program, ...overrides });
  const button = () => screen.findByRole("button", { name: "즐겨찾기" });
  const usage = () => screen.queryByRole("region", { name: "이용 통계" });
  const rows = () =>
    within(usage()!)
      .getAllByRole("term")
      .map((term) => [term.textContent, term.nextElementSibling!.textContent]);

  it("고칠 수 없는 회원도 즐겨찾기를 켜고, 이용 통계는 보지 못한다", async () => {
    const { sent } = open(DETAIL, {
      [`GET /api${DETAIL}`]: [detail({ can_edit: false, is_owner: false })],
      [`PUT ${FAVORITE}`]: [done],
    });
    await userEvent.click(await button());
    await screen.findByText("즐겨찾기에 추가했습니다.");
    expect(await button()).toHaveAttribute(...pressed(true));
    expect(sent()).toEqual([`PUT ${FAVORITE}`]);
    expect(usage()).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "수정" })).not.toBeInTheDocument();
  });

  it("소유자의 통계는 즐겨찾기를 바꾸면 다시 부른다", async () => {
    open(DETAIL, {
      [`GET /api${DETAIL}`]: [
        detail({ stats }),
        detail({ is_favorite: true, stats: { ...stats, favorite_count: 6 } }),
      ],
      [`PUT ${FAVORITE}`]: [done],
    });
    await button();
    expect(rows()).toEqual([
      ["조회", "1,280회"],
      ["다운로드", "17회"],
      ["즐겨찾기", "5명"],
    ]);
    await userEvent.click(await button());
    await screen.findByText("6명");
  });

  it("설치 파일이 없고 받은 적도 없으면 다운로드 줄을 뺀다", async () => {
    const empty = { view_count: 0, download_count: 0, favorite_count: 0 };
    open(DETAIL, {
      [`GET /api${DETAIL}`]: [detail({ stats: empty, download_url: "https://a.example/get" })],
    });
    await button();
    expect(rows()).toEqual([
      ["조회", "0회"],
      ["즐겨찾기", "0명"],
    ]);
  });

  it("설치 파일이 있으면 0회도 보여 준다", async () => {
    const installer = {
      id: "f",
      kind: "installer" as const,
      original_name: "a.zip",
      size: 1,
      sha256: "0".repeat(64),
      created_at: program.created_at,
    };
    open(DETAIL, {
      [`GET /api${DETAIL}`]: [
        detail({ stats: { ...stats, download_count: 0 }, installers: [installer] }),
      ],
    });
    await button();
    expect(rows()[1]).toEqual(["다운로드", "0회"]);
  });

  it("추가하려는데 볼 수 없게 됐으면 404 화면이 된다", async () => {
    open(DETAIL, {
      [`GET /api${DETAIL}`]: [detail(), gone],
      [`PUT ${FAVORITE}`]: [gone],
    });
    await userEvent.click(await button());
    expect(
      await screen.findByRole("heading", { level: 1, name: "페이지를 찾을 수 없습니다" }),
    ).toHaveFocus();
  });

  it("방문자에게는 버튼이 없다", async () => {
    open(DETAIL, {
      "GET /api/me": [() => errorResponse(401, "UNAUTHENTICATED")],
      [`GET /api${DETAIL}`]: [detail({ can_edit: false, is_owner: false })],
    });
    await screen.findByRole("heading", { level: 1, name: "MyTool" });
    expect(screen.queryByRole("button", { name: "즐겨찾기" })).not.toBeInTheDocument();
  });

  it("조회는 한 번만 알리고, 실패해도 아무것도 보여 주지 않는다", async () => {
    const VIEWS = `POST /api${DETAIL}/views`;
    const { queryClient, counts } = open(DETAIL, {
      [`GET /api${DETAIL}`]: [detail()],
      [VIEWS]: [() => errorResponse(500, "INTERNAL_ERROR")],
    });
    await button();
    await waitFor(() => expect(counts[VIEWS]).toBe(1));
    await act(() => queryClient.refetchQueries({ queryKey: ["programs", "detail"] }));
    expect(counts[`GET /api${DETAIL}`]).toBe(2);
    expect(counts[VIEWS]).toBe(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("볼 수 없는 프로그램과 수정 화면에서는 조회를 알리지 않는다", async () => {
    const { counts, router } = open(`${DETAIL}/edit`, {
      [`GET /api${DETAIL}`]: [detail(), gone],
    });
    await screen.findByRole("heading", { level: 1, name: "프로그램 수정" });
    await act(() => router.navigate(DETAIL));
    await screen.findByRole("heading", { level: 1, name: "페이지를 찾을 수 없습니다" });
    expect(counts[`POST /api${DETAIL}/views`]).toBeUndefined();
  });
});
