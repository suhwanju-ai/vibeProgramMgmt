import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";

import type { Me } from "../features/auth/session";
import type { Alerts } from "../features/checks/alerts";
import type { ImportJob } from "../features/imports/import-job";
import type { Program, RepositoryCheck } from "../features/programs/program";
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

type Answers = NonNullable<Parameters<typeof stubApi>[0]>;

const DETAIL = `/programs/${program.id}`;
const GET_PROGRAM = `GET /api${DETAIL}`;
const DISMISS = `POST /api${DETAIL}/repository-check/dismiss`;
const ALERTS = "GET /api/me/alerts";
const CHANGED_LIST = "GET /api/me/programs?attention=repository_changed";
const TOKEN = "PATCH /api/me/github-token";
const URL_A = "https://github.com/example/mytool";
const FIRST = "2026-12-31T03:00:00.000Z";
const SECOND = "2026-12-31T04:00:00.000Z";
const OWNER_TOKEN =
  "소유자가 등록한 GitHub 토큰을 쓸 수 없습니다. 소유자가 다시 등록해야 합니다.";
const DISMISSED = "이번 변경을 넘겼습니다. 저장소가 또 바뀌면 다시 알립니다.";

const admin: Me = {
  ...member,
  role: "admin",
  imports: { remaining_today: null, daily_limit: null },
};
const changed = (changed_at = FIRST): RepositoryCheck => ({
  state: "changed",
  changed_at,
  checked_at: FIRST,
  error_code: null,
  message: null,
});
const check = (
  state: "pending" | "unchanged" | "unavailable" | "off",
  overrides: Partial<Pick<RepositoryCheck, "checked_at" | "error_code" | "message">> = {},
): RepositoryCheck => ({
  state,
  changed_at: null,
  checked_at: null,
  error_code: null,
  message: null,
  ...overrides,
});
const json = (body: unknown) => () => Response.json(body);
const alerts = (value: Partial<Alerts>) =>
  json({ changed_repositories: 0, down_sites: 0, ...value });
const detail = (repository_check: RepositoryCheck | null, overrides: Partial<Program> = {}) =>
  json({ ...program, github_url: URL_A, repository_check, ...overrides });
const notFound = () => errorResponse(404, "NOT_FOUND");
const offline = () => Promise.reject<Response>(new TypeError("offline"));

function open(path: string, answers: Answers = {}, me: Me = member) {
  const stub = stubApi({ "GET /api/me": [json(me)], ...answers });
  const app = renderApp(path);
  const sent = () =>
    stub.calls
      .filter(([, init]) => init?.method !== "GET")
      .map(([url, init]) => [`${init?.method} ${url}`, JSON.parse(String(init?.body))]);
  return { ...stub, ...app, sent };
}
const heading = (name: string, level = 1) => screen.findByRole("heading", { level, name });
const button = (name: string) => screen.getByRole("button", { name });
const region = (name: string) => screen.findByRole("region", { name });
const menus = () => screen.getAllByRole("navigation", { name: "주 메뉴" });

describe("메뉴의 확인할 일", () => {
  it("회원은 내 프로그램에 장애와 저장소 변경을 합쳐 보인다", async () => {
    open("/", { [ALERTS]: [alerts({ changed_repositories: 2, down_sites: 1 })] });
    const links = await screen.findAllByRole("link", {
      name: "내 프로그램, 접속 장애 1건, 저장소 변경 2건",
    });
    expect(links).toHaveLength(2);
    for (const link of links) expect(link).toHaveTextContent("3");
  });

  it("장애가 0건이면 이름에서 뺀다", async () => {
    open("/", { [ALERTS]: [alerts({ changed_repositories: 120 })] });
    const [link] = await screen.findAllByRole("link", { name: "내 프로그램, 저장소 변경 120건" });
    expect(within(link!).getByText("99+")).toHaveAttribute("aria-hidden", "true");
  });

  it("관리자의 전체 장애는 관리와 프로그램 관리에서만 센다", async () => {
    open("/", { [ALERTS]: [alerts({ changed_repositories: 1, down_sites: 2 })] }, admin);
    await screen.findAllByRole("link", { name: "내 프로그램, 저장소 변경 1건" });
    const [sidebar, tabs] = menus();
    expect(
      within(sidebar!).getByRole("link", { name: "프로그램 관리, 접속 장애 2건" }),
    ).toHaveTextContent("2");
    const tab = within(tabs!).getByRole("button", { name: "관리, 접속 장애 2건" });
    await userEvent.click(tab);
    expect(tab).toHaveAttribute("aria-expanded", "true");
    expect(
      within(tabs!).getByRole("link", { name: "프로그램 관리, 접속 장애 2건" }),
    ).toHaveTextContent("2");
    expect(within(tabs!).getByRole("link", { name: "회원 관리" })).toBeInTheDocument();
  });

  it("화면을 옮기면 다시 부르고, 조건만 바꾸면 부르지 않는다. 실패하면 숫자를 지운다", async () => {
    const { counts } = open("/", {
      [ALERTS]: [alerts({ changed_repositories: 1 }), () => errorResponse(422, "VALIDATION_ERROR")],
      "GET /api/programs?type=app": [() => listResponse([])],
    });
    await screen.findAllByRole("link", { name: "내 프로그램, 저장소 변경 1건" });
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "종류" }), "앱");
    await screen.findByText("조건에 맞는 프로그램이 없습니다.");
    expect(counts[ALERTS]).toBe(1);

    await userEvent.click(within(menus()[0]!).getByRole("link", { name: "내 설정" }));
    await heading("내 설정");
    await waitFor(() =>
      expect(screen.getAllByRole("link", { name: "내 프로그램" })).toHaveLength(2),
    );
    expect(counts[ALERTS]).toBe(2);
  });

  it("방문자에게는 부르지 않는다", async () => {
    const { counts } = open("/", { "GET /api/me": [() => errorResponse(401, "UNAUTHENTICATED")] });
    await screen.findByText("공개된 프로그램이 없습니다.");
    expect(counts[ALERTS]).toBeUndefined();
  });
});

describe("내 프로그램", () => {
  const item = { ...programItem, alerts: { repository_changed: true, site_down: false } };

  it("요약의 링크로 조건을 건 목록을 열고, 조건을 지운다", async () => {
    const { router, counts } = open("/my/programs", {
      [ALERTS]: [alerts({ changed_repositories: 1 })],
      "GET /api/me/programs": [() => listResponse([item, { ...programItem, id: "b", name: "B" }])],
      [CHANGED_LIST]: [() => listResponse([item])],
    });
    const summary = within(await region("확인할 일"));
    await screen.findByText("프로그램 2개");
    expect(screen.getAllByText("저장소 변경됨")).toHaveLength(1);
    // 메뉴와 같은 값을 쓰고 따로 부르지 않는다.
    expect(counts[ALERTS]).toBe(1);

    await userEvent.click(summary.getByRole("link", { name: "저장소 변경 1건" }));
    await screen.findByText("프로그램 1개");
    expect(router.state.location.search).toBe("?attention=repository_changed");
    await userEvent.click(button("알림: 저장소 변경됨 조건 지우기"));
    await screen.findByText("프로그램 2개");
    expect(router.state.location.search).toBe("");
  });

  it("0건이면 요약이 없고, 조건만 건 빈 목록은 그렇게 말한다", async () => {
    open("/my/programs?attention=repository_changed", { [CHANGED_LIST]: [() => listResponse([])] });
    await screen.findByText("저장소가 바뀐 프로그램이 없습니다.");
    expect(screen.queryByRole("region", { name: "확인할 일" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "조건 모두 지우기" }).length).toBeGreaterThan(0);
  });

  it("다른 조건도 있으면 일반 문구를 쓴다", async () => {
    open("/my/programs?type=app&attention=repository_changed", {
      "GET /api/me/programs?type=app&attention=repository_changed": [() => listResponse([])],
    });
    expect(await screen.findByText("조건에 맞는 프로그램이 없습니다.")).toBeInTheDocument();
  });

  it("전체 목록은 조건을 보내지 않고 배지도 그리지 않는다", async () => {
    const { calls } = open("/?attention=repository_changed", {
      "GET /api/programs": [() => listResponse([item])],
    });
    await screen.findByText("프로그램 1개");
    expect(calls.map(([url]) => url)).toContain("/api/programs");
    expect(screen.queryByText("저장소 변경됨")).not.toBeInTheDocument();
  });
});

describe("상세의 자동 확인", () => {
  const panel = async () => within(await region("자동 확인"));

  it.each([
    [check("unchanged", { checked_at: FIRST }), "변경 없음2026년 12월 31일 오후 12:00에 확인"],
    [changed(), "변경됨2026년 12월 31일 오후 12:00에 확인"],
    [check("pending"), "확인 전아직 확인하지 않았습니다. 하루에 한 번 확인합니다."],
    [check("off"), "확인 안 함지금은 확인하지 않습니다."],
  ])("상태를 글자로 보인다: $state", async (value, text) => {
    open(DETAIL, { [GET_PROGRAM]: [detail(value)] });
    expect((await panel()).getByRole("definition").textContent).toBe(text);
  });

  it("중단한 프로그램은 까닭을 말한다", async () => {
    open(DETAIL, { [GET_PROGRAM]: [detail(check("off"), { status: "stopped" })] });
    expect(
      (await panel()).getByText("중단한 프로그램은 확인하지 않습니다."),
    ).toBeInTheDocument();
  });

  it.each([
    ["TOKEN_NOT_ALLOWED", true, true],
    ["GITHUB_TOKEN_INVALID", true, true],
    ["GITHUB_UNAVAILABLE", true, false],
    ["GITHUB_TOKEN_INVALID", false, false],
  ])("확인하지 못한 까닭 %s, 소유자 %s: 설정 링크 %s", async (error_code, is_owner, linked) => {
    const value = check("unavailable", { error_code, message: "까닭입니다.", checked_at: FIRST });
    open(DETAIL, { [GET_PROGRAM]: [detail(value, { is_owner })] }, is_owner ? member : admin);
    const shown = await panel();
    // 다른 관리자에게 자기 토큰을 다시 등록하라고 하지 않는다.
    expect(shown.getByText(is_owner ? "까닭입니다." : OWNER_TOKEN)).toBeInTheDocument();
    expect(shown.queryAllByText("까닭입니다.")).toHaveLength(is_owner ? 1 : 0);
    const link = shown.queryByRole("link", { name: "내 설정에서 토큰 확인" });
    if (linked) expect(link).toHaveAttribute("href", "/my/settings");
    else expect(link).not.toBeInTheDocument();
  });

  it("값이 없으면 제목도 없다", async () => {
    open(DETAIL, { [GET_PROGRAM]: [detail(null, { can_edit: false, is_owner: false })] });
    await heading("MyTool");
    expect(screen.queryByText("자동 확인")).not.toBeInTheDocument();
    expect(screen.queryByText("확인할 일")).not.toBeInTheDocument();
  });
});

describe("이번 변경 넘기기", () => {
  it("보인 값을 보내고, 알림으로 초점을 옮기고, 메뉴의 수를 다시 부른다", async () => {
    let respond!: (response: Response) => void;
    const { sent } = open(DETAIL, {
      [GET_PROGRAM]: [detail(changed())],
      [ALERTS]: [alerts({ changed_repositories: 1 }), alerts({ changed_repositories: 0 })],
      [DISMISS]: [() => new Promise((resolve) => (respond = resolve))],
    });
    const todos = within(await region("확인할 일"));
    expect(todos.getByRole("heading", { level: 3 })).toHaveTextContent("저장소 변경됨");
    expect(todos.getByRole("link", { name: "다시 정리" })).toHaveAttribute(
      "href",
      `${DETAIL}/reimport`,
    );
    await userEvent.click(button("이번 변경 넘기기"));
    const pending = await screen.findByRole("button", { name: "넘기는 중…" });
    expect(pending).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(pending);
    expect(sent()).toEqual([[DISMISS, { changed_at: FIRST }]]);

    respond(Response.json(check("unchanged", { checked_at: FIRST })));
    await waitFor(() => expect(screen.getByText(DISMISSED)).toHaveFocus());
    expect(screen.queryByRole("region", { name: "확인할 일" })).not.toBeInTheDocument();
    expect(within(await region("자동 확인")).getByText("변경 없음")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getAllByRole("link", { name: "내 프로그램" })).toHaveLength(2),
    );
  });

  it("그사이 또 바뀌었으면 남기고, 다시 누르면 새 값을 보낸다", async () => {
    const { sent } = open(DETAIL, {
      [GET_PROGRAM]: [detail(changed())],
      [DISMISS]: [json(changed(SECOND)), json(check("unchanged"))],
    });
    await region("확인할 일");
    await userEvent.click(button("이번 변경 넘기기"));
    const notice = await screen.findByText(
      "그사이 저장소가 또 바뀌었습니다. 확인한 뒤 다시 눌러 주세요.",
    );
    await waitFor(() => expect(notice).toHaveFocus());
    await userEvent.click(button("이번 변경 넘기기"));
    await screen.findByText(DISMISSED);
    expect(sent().map(([, body]) => body)).toEqual([
      { changed_at: FIRST },
      { changed_at: SECOND },
    ]);
  });

  it("실패하면 버튼 아래에 알리고 다시 누를 수 있다", async () => {
    open(DETAIL, {
      [GET_PROGRAM]: [detail(changed())],
      [DISMISS]: [offline, json(check("unchanged"))],
    });
    const todos = within(await region("확인할 일"));
    await userEvent.click(button("이번 변경 넘기기"));
    expect(await todos.findByRole("alert")).toHaveTextContent(/^서버에 연결하지 못했습니다/);
    expect(button("이번 변경 넘기기")).toHaveFocus();
    await userEvent.click(button("이번 변경 넘기기"));
    await screen.findByText(DISMISSED);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("볼 수 없게 됐으면 상세를 다시 불러 404 화면으로 바뀐다", async () => {
    open(DETAIL, { [GET_PROGRAM]: [detail(changed()), notFound], [DISMISS]: [notFound] });
    await region("확인할 일");
    await userEvent.click(button("이번 변경 넘기기"));
    expect(await heading("페이지를 찾을 수 없습니다")).toBeInTheDocument();
  });

  it("소유자가 아닌 관리자에게는 버튼이 없고, 마지막 확인의 실패를 덧붙인다", async () => {
    const value = { ...changed(), error_code: "GITHUB_UNAVAILABLE", message: "연결하지 못했습니다." };
    open(DETAIL, { [GET_PROGRAM]: [detail(value, { is_owner: false })] }, admin);
    const todos = within(await region("확인할 일"));
    expect(todos.getByText("소유자에게도 알림이 표시됩니다.")).toBeInTheDocument();
    expect(
      todos.getByText("마지막 확인은 실패했습니다. 연결하지 못했습니다."),
    ).toBeInTheDocument();
    expect(todos.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("바뀐 채로 토큰이 틀렸을 때", () => {
  const value = {
    ...changed(),
    error_code: "GITHUB_TOKEN_INVALID",
    message: "내 설정에서 토큰을 다시 등록해 주세요.",
  };

  it("소유자에게는 서버의 문구와 설정 링크를 보인다", async () => {
    open(DETAIL, { [GET_PROGRAM]: [detail(value)] });
    const todos = within(await region("확인할 일"));
    expect(
      todos.getByText(`마지막 확인은 실패했습니다. ${value.message}`),
    ).toBeInTheDocument();
    expect(todos.getByRole("link", { name: "내 설정에서 토큰 확인" })).toHaveAttribute(
      "href",
      "/my/settings",
    );
  });

  it("다른 관리자에게는 소유자의 토큰이라고 말하고 링크를 두지 않는다", async () => {
    open(DETAIL, { [GET_PROGRAM]: [detail(value, { is_owner: false })] }, admin);
    const todos = within(await region("확인할 일"));
    expect(todos.getByText(`마지막 확인은 실패했습니다. ${OWNER_TOKEN}`)).toBeInTheDocument();
    expect(screen.queryByText(/내 설정에서 토큰을 다시 등록/)).not.toBeInTheDocument();
    expect(todos.queryByRole("link", { name: "내 설정에서 토큰 확인" })).not.toBeInTheDocument();
  });
});

describe("소유자가 저장하지 않은 주소", () => {
  const PATCH = `PATCH /api${DETAIL}`;
  const URL_B = "https://github.com/example/other";
  const LATER = "2026-12-31T05:00:00.000Z";
  const SAVED =
    "주소를 저장했습니다. 저장소를 곧 확인합니다. 결과는 이 화면을 다시 열면 보입니다.";
  const description = (url: string) =>
    `지금 주소: ${url} 다시 저장하면 이 주소를 확인할 때 내 GitHub 토큰을 씁니다.`;
  const reason = {
    error_code: "TOKEN_URL_NOT_CONFIRMED",
    message: "저장소 주소를 소유자가 저장하지 않았습니다.",
    checked_at: FIRST,
  };
  const unconfirmed = check("unavailable", reason);
  const save = () => userEvent.click(button("주소 다시 저장"));

  it("지금 주소를 보이고 그대로 다시 보낸 뒤 알림으로 초점을 옮긴다", async () => {
    let respond!: (response: Response) => void;
    const { sent } = open(DETAIL, {
      [GET_PROGRAM]: [detail(unconfirmed)],
      [PATCH]: [() => new Promise((resolve) => (respond = resolve))],
    });
    const panel = within(await region("자동 확인"));
    expect(panel.getByText(reason.message)).toBeInTheDocument();
    expect(button("주소 다시 저장")).toHaveAccessibleDescription(description(URL_A));
    expect(panel.queryByRole("link", { name: "내 설정에서 토큰 확인" })).not.toBeInTheDocument();
    await save();
    await userEvent.click(await screen.findByRole("button", { name: "저장하는 중…" }));
    expect(sent()).toEqual([
      [PATCH, { github_url: URL_A, expected_updated_at: program.updated_at }],
    ]);

    respond(detail(check("pending"))());
    await waitFor(() => expect(panel.getByText(SAVED)).toHaveFocus());
    expect(panel.getByText("확인 전")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "주소 다시 저장" })).not.toBeInTheDocument();
  });

  it("소유자가 아닌 관리자에게는 까닭만 보인다", async () => {
    open(DETAIL, { [GET_PROGRAM]: [detail(unconfirmed, { is_owner: false })] }, admin);
    const panel = within(await region("자동 확인"));
    expect(panel.getByText(reason.message)).toBeInTheDocument();
    expect(panel.queryByRole("button")).not.toBeInTheDocument();
    expect(panel.queryByText(/지금 주소|내 GitHub 토큰/)).not.toBeInTheDocument();
  });

  it("그사이 바뀌었으면 새 주소를 보이고, 다시 누르면 새 주소를 보낸다", async () => {
    const { sent } = open(DETAIL, {
      [GET_PROGRAM]: [
        detail(unconfirmed),
        detail(unconfirmed, { github_url: URL_B, updated_at: LATER }),
      ],
      [PATCH]: [() => errorResponse(409, "EDIT_CONFLICT"), detail(check("pending"))],
    });
    await region("자동 확인");
    await save();
    const notice = await screen.findByText(
      "그사이 프로그램이 바뀌었습니다. 주소를 확인한 뒤 다시 눌러 주세요.",
    );
    await waitFor(() => expect(notice).toHaveFocus());
    expect(button("주소 다시 저장")).toHaveAccessibleDescription(description(URL_B));
    expect(sent()).toHaveLength(1);
    await save();
    await screen.findByText(SAVED);
    expect(sent()[1]).toEqual([PATCH, { github_url: URL_B, expected_updated_at: LATER }]);
  });

  it("그사이 할 일이 없어졌으면 다시 누르라고 하지 않는다", async () => {
    open(DETAIL, {
      [GET_PROGRAM]: [detail(unconfirmed), detail(check("unchanged", { checked_at: SECOND }))],
      [PATCH]: [() => errorResponse(409, "EDIT_CONFLICT")],
    });
    await region("자동 확인");
    await save();
    expect(
      await screen.findByText("그사이 프로그램이 바뀌어 최신 내용을 불러왔습니다."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "주소 다시 저장" })).not.toBeInTheDocument();
  });

  it("실패하면 버튼 아래에 알리고 다시 누를 수 있다", async () => {
    open(DETAIL, {
      [GET_PROGRAM]: [detail(unconfirmed)],
      [PATCH]: [offline, detail(check("pending"))],
    });
    const panel = within(await region("자동 확인"));
    await save();
    expect(await panel.findByRole("alert")).toHaveTextContent(/^서버에 연결하지 못했습니다/);
    expect(button("주소 다시 저장")).toHaveFocus();
    await save();
    await screen.findByText(SAVED);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("볼 수 없게 됐으면 404 화면으로 바뀐다", async () => {
    open(DETAIL, { [GET_PROGRAM]: [detail(unconfirmed), notFound], [PATCH]: [notFound] });
    await region("자동 확인");
    await save();
    expect(await heading("페이지를 찾을 수 없습니다")).toBeInTheDocument();
  });

  it("저장소 변경 알림이 있으면 확인할 일에만 두고, 저장하면 옛 이유가 남아도 버튼을 뺀다", async () => {
    const value = { ...changed(), ...reason };
    open(DETAIL, { [GET_PROGRAM]: [detail(value)], [PATCH]: [detail(value)] });
    const todos = within(await region("확인할 일"));
    expect(screen.getAllByRole("button", { name: "주소 다시 저장" })).toHaveLength(1);
    expect(todos.getByText(`마지막 확인은 실패했습니다. ${reason.message}`)).toBeInTheDocument();
    await save();
    await waitFor(() => expect(todos.getByText(SAVED)).toHaveFocus());
    expect(todos.queryByRole("button", { name: "주소 다시 저장" })).not.toBeInTheDocument();
    expect(todos.getByRole("button", { name: "이번 변경 넘기기" })).toBeInTheDocument();
  });
});

describe("다시 정리에서 달라진 것이 없을 때", () => {
  const ID = "0193f5a0-4444-7000-8000-000000000001";
  const NOTHING = "저장소는 바뀌었지만 프로그램 정보에서 달라진 것은 없습니다.";
  const NEWER =
    "이 정리를 시작한 뒤에 저장소가 또 바뀌었습니다. 다시 정리하면 새 변경까지 비교합니다.";
  const job = (created_at: string): ImportJob => ({
    id: ID,
    status: "succeeded",
    github_url: URL_A,
    program_id: program.id,
    is_private: false,
    error_code: null,
    message: null,
    retry_at: null,
    draft: {
      name: null,
      type: null,
      summary: null,
      description: null,
      features: [],
      tech_stack: [],
      install_guide: null,
      usage_guide: null,
      tags: [],
      version: null,
      website_url: null,
    },
    created_at,
    finished_at: null,
  });
  const compare = async (value: RepositoryCheck | null, answers: Answers = {}, owner = true) => {
    const app = open(
      `${DETAIL}/reimport?job=${ID}`,
      {
        [GET_PROGRAM]: [detail(value, { is_owner: owner })],
        [`GET /api/imports/${ID}`]: [json(job("2026-12-31T03:30:00.000Z"))],
        ...answers,
      },
      owner ? member : admin,
    );
    await heading("달라진 항목이 없습니다.", 2);
    return app;
  };

  it("PATCH 없이 바로 넘기고 상세에서 알린다", async () => {
    const { router, sent } = await compare(changed(), { [DISMISS]: [json(check("unchanged"))] });
    expect(screen.getByText(NOTHING)).toBeInTheDocument();
    await userEvent.click(button("이번 변경 넘기기"));
    expect(await screen.findByText(DISMISSED)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(DETAIL);
    expect(sent()).toEqual([[DISMISS, { changed_at: FIRST }]]);
  });

  it("넘기는 사이 또 바뀌었으면 머물며 다시 정리하라고 한다", async () => {
    const { router } = await compare(changed(), { [DISMISS]: [json(changed(SECOND))] });
    await userEvent.click(button("이번 변경 넘기기"));
    await waitFor(() => expect(screen.getByText(NEWER)).toHaveFocus());
    expect(screen.queryByRole("button", { name: "이번 변경 넘기기" })).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe(`${DETAIL}/reimport`);
  });

  it("정리한 뒤에 알아차린 변경은 여기서 넘기지 않는다", async () => {
    await compare(changed(SECOND));
    expect(screen.getByText(NEWER)).toBeInTheDocument();
    expect(screen.queryByText(NOTHING)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "이번 변경 넘기기" })).not.toBeInTheDocument();
  });

  it("소유자가 아닌 관리자에게는 넘기기가 없고, 바뀐 것이 없으면 아무 말도 없다", async () => {
    await compare(changed(), {}, false);
    expect(screen.getByText(NOTHING)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "이번 변경 넘기기" })).not.toBeInTheDocument();
  });

  it("저장소가 그대로면 돌아가는 링크만 있다", async () => {
    await compare(check("unchanged"));
    expect(screen.queryByText(NOTHING)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "이번 변경 넘기기" })).not.toBeInTheDocument();
  });

  it("README.md의 비교에는 알림이 남는다고 말한다", async () => {
    open(`${DETAIL}/reimport`, {
      [GET_PROGRAM]: [detail(changed())],
      "POST /api/imports/readme": [
        json({
          status: "succeeded",
          error_code: null,
          message: null,
          draft: { ...job(FIRST).draft, summary: "새 소개" },
          remaining_today: 18,
        }),
      ],
    });
    await heading("다시 정리");
    const file = new File(["# MyTool"], "README.md", { type: "text/markdown" });
    await userEvent.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, file);
    expect(
      await screen.findByText(
        "README.md로 정리하면 저장소 변경 알림은 남습니다. 프로그램 상세에서 넘길 수 있습니다.",
      ),
    ).toBeInTheDocument();
  });
});

describe("내 설정의 토큰 허용", () => {
  const token = (allow_background_check: boolean) => ({
    registered: true,
    last4: "a1B2",
    updated_at: FIRST,
    allow_background_check,
  });
  const me = (allow: boolean) => json({ ...member, github_token: token(allow) });
  const box = () => screen.getByRole("checkbox", { name: "저장소 변경을 확인할 때도 이 토큰 쓰기" });
  const settings = async (answers: Answers) => {
    const app = open("/my/settings", answers);
    await heading("내 설정");
    return app;
  };

  it("토큰이 없으면 그리지 않는다", async () => {
    await settings({});
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("Space로 켜고 끄면 바로 저장하고 초점을 남긴다", async () => {
    const { sent } = await settings({
      "GET /api/me": [me(false)],
      [TOKEN]: [json(token(true)), json(token(false))],
    });
    expect(box()).not.toBeChecked();
    box().focus();
    await userEvent.keyboard(" ");
    await screen.findByText(/^허용했습니다\. 내 프로그램의 저장소를 곧 확인합니다\./);
    expect(box()).toBeChecked();
    expect(box()).toHaveFocus();
    expect(screen.getByLabelText("새 토큰으로 교체")).toHaveAccessibleDescription(
      /허용은 그대로 유지됩니다\./,
    );
    await userEvent.keyboard(" ");
    await screen.findByText("저장소 확인에 이 토큰을 쓰지 않습니다.");
    expect(box()).not.toBeChecked();
    expect(sent().map(([, body]) => body)).toEqual([
      { allow_background_check: true },
      { allow_background_check: false },
    ]);
  });

  it("보내는 동안 다시 누르지 못하고, 실패하면 되돌리고 까닭을 알린다", async () => {
    let respond!: (response: Response) => void;
    const { sent } = await settings({
      "GET /api/me": [me(false)],
      [TOKEN]: [() => new Promise((resolve) => (respond = resolve))],
    });
    await userEvent.click(box());
    await waitFor(() => expect(box()).toHaveAttribute("aria-disabled", "true"));
    expect(box()).toBeChecked();
    await userEvent.click(box());
    expect(sent()).toHaveLength(1);
    respond(errorResponse(500, "INTERNAL_ERROR"));
    expect(await screen.findByRole("alert")).toHaveTextContent("오류 번호 req-1");
    expect(box()).not.toBeChecked();
  });

  it("토큰이 이미 없으면 없는 모습으로 바꾸고 제목으로 초점을 옮긴다", async () => {
    await settings({ "GET /api/me": [me(false), me(false), json(member)], [TOKEN]: [notFound] });
    await userEvent.click(box());
    await screen.findByText("등록된 토큰이 없습니다.");
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("heading", { name: "GitHub 토큰" })).toHaveFocus());
  });

  it("허용한 토큰을 지울 때는 저장소 확인도 멈춘다고 말한다", async () => {
    await settings({ "GET /api/me": [me(true)] });
    await userEvent.click(button("토큰 삭제"));
    expect(await screen.findByRole("dialog")).toHaveAccessibleDescription(
      /비공개 저장소의 변경도 확인할 수 없게 됩니다\./,
    );
  });
});
