import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";

import type { Me } from "../features/auth/session";
import type { Program, SiteApproval, SiteCheck } from "../features/programs/program";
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
const ALLOW = `PUT /api${DETAIL}/site-check/approval`;
const REMOVE = `DELETE /api${DETAIL}/site-check/approval`;
const ALERTS = "GET /api/me/alerts";
const BLOCKED_COUNT = "GET /api/programs?attention=site_blocked&size=1";
const URL_A = "http://intra.example/";
const URL_B = "http://other.example/";
const IP_A = "192.168.0.10";
const IP_B = "192.168.0.11";
const AT = "2026-12-31T02:24:00.000Z";
const SINCE = "2026-12-31T02:14:00.000Z";
const ASK_ADMIN = "사내 주소라 점검하지 않습니다. 관리자에게 허용을 요청해 주세요.";
const CHANGED = "그사이 주소나 IP가 바뀌었습니다. 바뀐 값을 확인해 주세요.";

const admin: Me = {
  ...member,
  role: "admin",
  imports: { remaining_today: null, daily_limit: null },
};
const check = (
  state: "pending" | "up" | "blocked" | "off",
  overrides: Partial<Omit<SiteCheck, "state" | "since">> = {},
): SiteCheck => ({
  state,
  since: null,
  checked_at: null,
  http_status: null,
  error_code: null,
  message: null,
  approval: null,
  ...overrides,
});
const down: SiteCheck = {
  ...check("up"),
  state: "down",
  since: SINCE,
  checked_at: AT,
  http_status: 502,
  error_code: "HTTP_ERROR",
  message: "사이트가 오류(502)로 답했습니다.",
};
const target = (website_url = URL_A, ip = IP_A) => ({ website_url, ip });
const approval = (approved: boolean, website_url?: string, ip?: string): SiteApproval => ({
  approved,
  ...target(website_url, ip),
});
const internal = (value: SiteApproval | null) =>
  check("blocked", {
    checked_at: AT,
    error_code: "ADDRESS_INTERNAL",
    message: ASK_ADMIN,
    approval: value,
  });
const json = (body: unknown) => () => Response.json(body);
const detail = (site_check: SiteCheck | null, overrides: Partial<Program> = {}) =>
  json({ ...program, type: "website", website_url: URL_A, site_check, ...overrides });
const conflict = () => errorResponse(409, "EDIT_CONFLICT");
const notFound = () => errorResponse(404, "NOT_FOUND");
const noContent = () => new Response(null, { status: 204 });
const offline = () => Promise.reject<Response>(new TypeError("offline"));

function open(path: string, answers: Answers = {}, me: Me = member) {
  const stub = stubApi({ "GET /api/me": [json(me)], ...answers });
  const app = renderApp(path);
  const sent = () =>
    stub.calls
      .filter(([, init]) => init?.method !== "GET")
      .map(([url, init]) => [
        `${init?.method} ${url}`,
        init?.body ? JSON.parse(String(init.body)) : undefined,
      ]);
  return { ...stub, ...app, sent };
}
const heading = (name: string, level = 1) => screen.findByRole("heading", { level, name });
const button = (name: string) => screen.getByRole("button", { name });
const region = async (name: string) => within(await screen.findByRole("region", { name }));
const panel = () => region("자동 확인");
const click = (name: string) => userEvent.click(button(name));

describe("상세의 웹사이트 접속", () => {
  it.each([
    ["정상", check("up", { checked_at: AT, http_status: 200 }), "정상2026년 12월 31일 오전 11:24에 점검"],
    [
      "옮겨지는 주소",
      check("up", { checked_at: AT, http_status: 302 }),
      "정상다른 주소로 옮겨지는 주소입니다. 옮겨 간 곳은 점검하지 않으니 마지막 주소를 등록해 주세요." +
        "2026년 12월 31일 오전 11:24에 점검",
    ],
    ["장애", down, "장애2026년 12월 31일 오전 11:24에 점검"],
    ["점검 전", check("pending"), "점검 전곧 점검합니다. 결과는 이 화면을 다시 열면 보입니다."],
    ["사내 주소", internal(null), `점검 안 함${ASK_ADMIN}`],
    ["꺼짐", check("off"), "점검 안 함지금은 점검하지 않습니다."],
  ])("소유자에게 상태를 글자로 보인다: %s", async (_, value, text) => {
    open(DETAIL, { [GET_PROGRAM]: [detail(value)] });
    expect((await panel()).getByRole("definition").textContent).toBe(text);
    expect((await panel()).queryByRole("button")).not.toBeInTheDocument();
  });

  it("운영 중이 아니면 까닭을 말한다", async () => {
    open(DETAIL, { [GET_PROGRAM]: [detail(check("off"), { status: "developing" })] });
    expect((await panel()).getByText("'운영 중'일 때만 점검합니다.")).toBeInTheDocument();
  });

  it("장애는 저장소 변경보다 먼저 확인할 일에 두고, 저절로 읽지 않는다", async () => {
    open(DETAIL, {
      [GET_PROGRAM]: [
        detail(down, {
          github_url: "https://github.com/example/mytool",
          repository_check: {
            state: "changed",
            changed_at: AT,
            checked_at: AT,
            error_code: null,
            message: null,
          },
        }),
      ],
    });
    const todos = await region("확인할 일");
    const names = todos.getAllByRole("heading", { level: 3 }).map((item) => item.textContent);
    expect(names).toEqual(["접속 장애", "저장소 변경됨"]);
    expect(todos.getByText("사이트가 오류(502)로 답했습니다.")).toBeInTheDocument();
    expect(todos.getByText("2026년 12월 31일 오전 11:14부터")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    const terms = (await panel()).getAllByRole("term").map((item) => item.textContent);
    expect(terms).toEqual(["웹사이트 접속", "GitHub 저장소"]);
  });

  it("장애만 있으면 넘기기나 다시 정리를 두지 않는다", async () => {
    open(DETAIL, { [GET_PROGRAM]: [detail(down)] });
    const todos = await region("확인할 일");
    expect(todos.queryByRole("button")).not.toBeInTheDocument();
    expect(todos.queryByRole("link")).not.toBeInTheDocument();
  });

  it("다른 회원에게는 제목도 없다", async () => {
    open(DETAIL, { [GET_PROGRAM]: [detail(null, { can_edit: false, is_owner: false })] });
    await heading("MyTool");
    expect(screen.queryByText("자동 확인")).not.toBeInTheDocument();
    expect(screen.queryByText("확인할 일")).not.toBeInTheDocument();
  });
});

describe("사내 주소 허용", () => {
  const blocked = internal(approval(false));

  it("관리자에게 IP를 보이고, 확인한 값을 보내고, 제목으로 초점을 옮긴다", async () => {
    let respond!: (response: Response) => void;
    const { sent, counts } = open(
      DETAIL,
      {
        [GET_PROGRAM]: [detail(blocked)],
        [ALLOW]: [() => new Promise((resolve) => (respond = resolve))],
      },
      admin,
    );
    const shown = await panel();
    expect(
      shown.getByText("사내 주소라 점검하지 않습니다. 확인한 뒤 허용할 수 있습니다."),
    ).toBeInTheDocument();
    expect(shown.queryByText(ASK_ADMIN)).not.toBeInTheDocument();
    expect(shown.getByText(IP_A)).toBeInTheDocument();
    await waitFor(() => expect(counts[ALERTS]).toBe(1));

    await click("이 주소 점검 허용");
    const dialog = screen.getByRole("dialog", { name: "이 사내 주소를 점검할까요?" });
    expect(button("취소")).toHaveFocus();
    expect(dialog).toHaveAccessibleDescription(new RegExp(`주소 ${URL_A} IP ${IP_A} .*재부팅`));
    await click("점검 허용");
    await userEvent.click(await screen.findByRole("button", { name: "허용하는 중…" }));
    expect(sent()).toEqual([[ALLOW, target()]]);

    respond(Response.json(check("pending", { approval: approval(true) })));
    expect(await screen.findByText("점검을 허용했습니다.")).toBeInTheDocument();
    expect(await heading("자동 확인", 2)).toHaveFocus();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(shown.getByText("점검 전")).toBeInTheDocument();
    expect(shown.getByText(/^사내 주소 점검 허용됨/)).toHaveTextContent(IP_A);
    expect(button("허용 취소")).toBeInTheDocument();
    await waitFor(() => expect(counts[ALERTS]).toBe(2));
  });

  it("그사이 바뀌었으면 허용하지 않고 바뀐 값을 보인다", async () => {
    const { sent } = open(
      DETAIL,
      {
        [GET_PROGRAM]: [
          detail(blocked),
          detail(internal(approval(false, URL_B, IP_B)), { website_url: URL_B }),
        ],
        [ALLOW]: [conflict],
      },
      admin,
    );
    await panel();
    await click("이 주소 점검 허용");
    await click("점검 허용");
    const notice = await screen.findByText(CHANGED);
    expect(notice.parentElement).toHaveFocus();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect((await panel()).getByText(IP_B)).toBeInTheDocument();
    // 저절로 다시 보내지 않는다.
    expect(sent()).toHaveLength(1);
    await click("이 주소 점검 허용");
    expect(screen.getByRole("dialog")).toHaveTextContent(URL_B);
    expect(screen.queryByText(CHANGED)).not.toBeInTheDocument();
  });

  it("그사이 웹사이트가 아니게 됐어도 결과를 알린다", async () => {
    open(
      DETAIL,
      {
        [GET_PROGRAM]: [detail(blocked), detail(null, { type: "local", website_url: null })],
        [ALLOW]: [conflict],
      },
      admin,
    );
    await panel();
    await click("이 주소 점검 허용");
    await click("점검 허용");
    expect((await screen.findByText(CHANGED)).parentElement).toHaveFocus();
  });

  it("응답을 잃으면 창에 알리고, 다시 눌러 이미 허용됐으면 성공으로 본다", async () => {
    open(
      DETAIL,
      {
        [GET_PROGRAM]: [
          detail(blocked),
          detail(check("pending", { approval: approval(true) })),
        ],
        [ALLOW]: [offline, conflict],
      },
      admin,
    );
    await panel();
    await click("이 주소 점검 허용");
    await click("점검 허용");
    expect(await screen.findByRole("alert")).toHaveTextContent(/^서버에 연결하지 못했습니다/);
    await click("점검 허용");
    expect(await screen.findByText("점검을 허용했습니다.")).toBeInTheDocument();
  });

  it("Esc로 닫으면 버튼으로 돌아가고 아무것도 보내지 않는다", async () => {
    const { sent } = open(DETAIL, { [GET_PROGRAM]: [detail(blocked)] }, admin);
    await panel();
    await click("이 주소 점검 허용");
    await userEvent.keyboard("{Escape}");
    expect(button("이 주소 점검 허용")).toHaveFocus();
    expect(sent()).toEqual([]);
  });

  it("볼 수 없게 됐으면 404 화면으로 바뀐다", async () => {
    open(DETAIL, { [GET_PROGRAM]: [detail(blocked), notFound], [ALLOW]: [notFound] }, admin);
    await panel();
    await click("이 주소 점검 허용");
    await click("점검 허용");
    expect(await heading("페이지를 찾을 수 없습니다")).toBeInTheDocument();
  });

  it("허용할 수 없는 주소에는 이유만 있다", async () => {
    const value = check("blocked", {
      error_code: "ADDRESS_FORBIDDEN",
      message: "점검할 수 없는 주소입니다.",
    });
    open(DETAIL, { [GET_PROGRAM]: [detail(value)] }, admin);
    const shown = await panel();
    expect(shown.getByText("점검할 수 없는 주소입니다.")).toBeInTheDocument();
    expect(shown.queryByRole("button")).not.toBeInTheDocument();
  });

  it("회원에게는 서버가 잘못 주어도 IP와 버튼을 그리지 않는다", async () => {
    open(DETAIL, { [GET_PROGRAM]: [detail(blocked)] });
    const shown = await panel();
    expect(shown.getByText(ASK_ADMIN)).toBeInTheDocument();
    expect(screen.queryByText(IP_A)).not.toBeInTheDocument();
    expect(shown.queryByRole("button")).not.toBeInTheDocument();
  });

  it("허용을 취소하면 상세를 다시 부르고 알린다. 실패하면 버튼 아래에 알린다", async () => {
    const { sent } = open(
      DETAIL,
      {
        [GET_PROGRAM]: [
          detail(check("up", { checked_at: AT, http_status: 200, approval: approval(true) })),
          detail(blocked),
        ],
        [REMOVE]: [offline, noContent],
      },
      admin,
    );
    const shown = await panel();
    await click("허용 취소");
    expect(await shown.findByRole("alert")).toHaveTextContent(/^서버에 연결하지 못했습니다/);
    await click("허용 취소");
    expect(await screen.findByText("허용을 취소했습니다.")).toBeInTheDocument();
    await waitFor(async () => expect(await heading("자동 확인", 2)).toHaveFocus());
    expect(button("이 주소 점검 허용")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(sent()).toEqual([
      [REMOVE, undefined],
      [REMOVE, undefined],
    ]);
  });
});

describe("목록", () => {
  const item = { ...programItem, alerts: { repository_changed: true, site_down: true } };

  it("회원은 요약에서 접속 장애 목록을 열고, 카드에 배지 두 개가 있다", async () => {
    const { router } = open("/my/programs", {
      [ALERTS]: [json({ changed_repositories: 1, down_sites: 1 })],
      "GET /api/me/programs?attention=site_down": [() => listResponse([item])],
    });
    const summary = await region("확인할 일");
    expect(summary.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "접속 장애 1건",
      "저장소 변경 1건",
    ]);
    await userEvent.click(summary.getByRole("link", { name: "접속 장애 1건" }));
    await screen.findByText("프로그램 1개");
    expect(router.state.location.search).toBe("?attention=site_down");
    expect(button("알림: 접속 장애 조건 지우기")).toBeInTheDocument();
    const card = screen.getByRole("link", { name: "MyTool" }).closest("li")!;
    expect(card).toHaveTextContent(/접속 장애저장소 변경됨/);
  });

  it("관리자의 내 프로그램에는 전체 장애 수를 섞지 않는다", async () => {
    open(
      "/my/programs",
      { [ALERTS]: [json({ changed_repositories: 1, down_sites: 5 })] },
      admin,
    );
    const summary = await region("확인할 일");
    expect(summary.getAllByRole("link")).toHaveLength(1);
    expect(summary.getByRole("link", { name: "저장소 변경 1건" })).toBeInTheDocument();
  });

  it.each([
    ["mine", "/my/programs", "GET /api/me/programs", member],
    ["admin", "/admin/programs", "GET /api/programs", admin],
  ])("장애 조건만 건 빈 목록은 그렇게 말한다: %s", async (_, path, list, me) => {
    open(`${path}?attention=site_down`, { [`${list}?attention=site_down`]: [() => listResponse([])] }, me);
    expect(await screen.findByText("접속 장애인 프로그램이 없습니다.")).toBeInTheDocument();
  });

  it("회원은 허용 대기 조건을 쓸 수 없고, 홈은 장애 조건과 배지가 없다", async () => {
    const { calls } = open("/my/programs?attention=site_blocked", {
      "GET /api/me/programs": [() => listResponse([programItem])],
    });
    await screen.findByText("프로그램 1개");
    expect(calls.map(([url]) => url)).toContain("/api/me/programs");
    expect(screen.queryByText(/점검 허용 대기/)).not.toBeInTheDocument();
  });

  it("홈은 장애 조건을 보내지 않고 배지도 그리지 않는다", async () => {
    const { calls } = open("/?attention=site_down", {
      "GET /api/programs": [() => listResponse([item])],
    });
    await screen.findByText("프로그램 1개");
    expect(calls.map(([url]) => url)).toContain("/api/programs");
    expect(screen.queryByText("접속 장애")).not.toBeInTheDocument();
  });

  it("관리자는 장애와 허용 대기를 모아 보고, 메뉴에는 장애만 센다", async () => {
    const { router } = open(
      "/admin/programs",
      {
        [ALERTS]: [json({ changed_repositories: 0, down_sites: 2 })],
        [BLOCKED_COUNT]: [() => listResponse([programItem], { total: 3, size: 1 })],
        "GET /api/programs": [() => listResponse([item])],
        "GET /api/programs?attention=site_blocked": [() => listResponse([])],
      },
      admin,
    );
    const table = await screen.findByRole("table", { name: "프로그램" });
    expect(within(table).getByText("접속 장애")).toBeInTheDocument();
    expect(within(table).queryByText("저장소 변경됨")).not.toBeInTheDocument();
    const summary = await region("확인할 일");
    expect(summary.getByRole("link", { name: "접속 장애 2건" })).toHaveAttribute(
      "href",
      "/admin/programs?attention=site_down",
    );
    expect(
      screen.getAllByRole("link", { name: "프로그램 관리, 접속 장애 2건" }).length,
    ).toBeGreaterThan(0);
    await userEvent.click(await summary.findByRole("link", { name: "점검 허용 대기 3건" }));
    expect(
      await screen.findByText("허용을 기다리는 사내 주소가 없습니다."),
    ).toBeInTheDocument();
    expect(router.state.location.search).toBe("?attention=site_blocked");
    expect(button("알림: 점검 허용 대기 조건 지우기")).toBeInTheDocument();
  });

  it("할 일이 없거나 세지 못하면 요약이 없다", async () => {
    open("/admin/programs", { [BLOCKED_COUNT]: [() => errorResponse(422, "VALIDATION_ERROR")] }, admin);
    await screen.findByText("아직 등록된 프로그램이 없습니다.");
    expect(screen.queryByRole("region", { name: "확인할 일" })).not.toBeInTheDocument();
  });
});
