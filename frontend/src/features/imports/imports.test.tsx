import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  errorResponse,
  member,
  preloadPages,
  program,
  renderApp,
  stubApi,
} from "../../test-utils";
import type { ImportDraft, ImportJob } from "./import-job";

beforeAll(() => preloadPages());
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
});

const ID = "0193f5a0-4444-7000-8000-000000000001";
const ID_2 = "0193f5a0-4444-7000-8000-000000000002";
const URL_A = "https://github.com/example/mytool";
const URL_B = "https://github.com/example/other";
const POST = "POST /api/imports";
const GET = `GET /api/imports/${ID}`;
const GET_2 = `GET /api/imports/${ID_2}`;

const draft: ImportDraft = {
  name: "mytool",
  type: "local",
  summary: "사진을 날짜별로 정리하는 도구",
  description: "## 소개\n<script>alert(1)</script>",
  features: ["날짜별 폴더"],
  tech_stack: ["Python"],
  install_guide: null,
  tags: ["사진"],
  version: "1.2.0",
  website_url: "https://example.com",
};
const job = (overrides: Partial<ImportJob> = {}): ImportJob => ({
  id: ID,
  status: "queued",
  github_url: URL_A,
  program_id: null,
  is_private: null,
  error_code: null,
  message: null,
  retry_at: null,
  draft: null,
  created_at: "2026-12-26T01:00:00.000Z",
  finished_at: null,
  ...overrides,
});
const answer =
  (overrides: Partial<ImportJob> = {}) =>
  () =>
    Response.json(job(overrides));
const done = (overrides: Partial<ImportJob> = {}) =>
  answer({ status: "succeeded", is_private: false, draft, ...overrides });
const started =
  (id = ID) =>
  () =>
    Response.json({ id, status: "queued", remaining_today: null }, { status: 202 });
const inProgress = () =>
  Response.json(
    {
      error: {
        code: "IMPORT_IN_PROGRESS",
        message: "이미 진행 중인 자동 정리가 있습니다. 끝난 뒤 다시 시도해 주세요.",
        fields: {},
        details: { import_id: ID },
        request_id: "req-1",
      },
    },
    { status: 409 },
  );
const offline = () => Promise.reject<Response>(new TypeError("Failed to fetch"));

const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
const field = (name: string | RegExp) => screen.getByRole("textbox", { name });
const button = (name: string) => screen.getByRole("button", { name });
const panel = () => within(screen.getByRole("region", { name: "GitHub로 초안 만들기" }));
const live = () => panel().getByRole("status");
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const posts = (calls: ReturnType<typeof stubApi>["calls"], path = "/api/imports") =>
  calls
    .filter(([sent, init]) => sent === path && init?.method === "POST")
    .map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);

async function open(answers: Parameters<typeof stubApi>[0] = {}, search = "") {
  const stub = stubApi({
    "GET /api/me": [() => Response.json(member)],
    [POST]: [started()],
    ...answers,
  });
  const app = renderApp(`/programs/new${search}`);
  await screen.findByRole("heading", { level: 1, name: "프로그램 등록" });
  return { ...stub, ...app };
}

async function start(url = URL_A) {
  await user.type(field("GitHub 주소"), `${url}{Enter}`);
}

describe("시작과 진행", () => {
  it("주소를 검사하고, Enter로 시작해 2초마다 확인하고 빈 항목을 채운다", async () => {
    const { calls, counts, router } = await open({
      [GET]: [answer(), answer({ status: "fetching" }), answer({ status: "summarizing" }), done()],
    });

    await user.click(button("자동 정리"));
    expect(field("GitHub 주소")).toHaveAccessibleDescription(
      /오류: GitHub 저장소 주소를 입력해 주세요\./,
    );
    expect(field("GitHub 주소")).toHaveFocus();
    await user.type(field("GitHub 주소"), "https://gitlab.com/a/b");
    expect(screen.queryByText(/^오류:/)).not.toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(await screen.findByText(/^오류: https:\/\/github\.com/)).toBeInTheDocument();
    expect(posts(calls)).toEqual([]);

    await user.clear(field("GitHub 주소"));
    await start(`${URL_A}/tree/main`);
    await waitFor(() => expect(live()).toHaveTextContent("순서를 기다리는 중"));
    expect(posts(calls)).toEqual([{ github_url: `${URL_A}/tree/main` }]);
    expect(button("자동 정리 중…")).toHaveAttribute("aria-disabled", "true");
    expect(field("GitHub 주소")).toHaveAttribute("readonly");
    expect(router.state.location.search).toBe(`?import=${ID}`);
    expect(router.state.historyAction).toBe("REPLACE");

    await waitFor(() => expect(counts[GET]).toBe(1));
    await user.type(field("버전"), "9.9");
    await user.click(field("이름 필수"));
    await wait(2_000);
    expect(live()).toHaveTextContent("저장소 읽는 중");
    expect(screen.getByText("1 저장소 읽기 (진행 중)")).toHaveAttribute("aria-current", "step");
    expect(screen.getByText(/^자동 정리: 저장소 읽는 중/)).toBeInTheDocument();
    await wait(2_000);
    expect(live()).toHaveTextContent("정리하는 중");
    await wait(2_000);

    expect(live()).toHaveTextContent("초안을 채웠습니다. 내용을 확인한 뒤 등록해 주세요.");
    // 초점이 있던 이름은 비었어도 채우지 않는다.
    expect(field("이름 필수")).toHaveFocus();
    expect(field("이름 필수")).toHaveValue("");
    expect(field("버전")).toHaveValue("9.9");
    expect(field("한 줄 소개 필수")).toHaveValue(draft.summary);
    expect(field("상세 소개")).toHaveValue(draft.description);
    expect(screen.getByRole("radio", { name: "로컬 프로그램" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "비공개" })).toBeChecked();
    expect(field("GitHub 주소")).toHaveValue(URL_A);
    expect(field("GitHub 주소")).not.toHaveAttribute("readonly");
    expect(
      screen.getByText("채운 항목: 종류, 한 줄 소개, 상세 소개, 주요 기능, 태그, 기술 스택"),
    ).toBeInTheDocument();
    expect(screen.getByText("이미 입력해 그대로 둔 항목: 이름, 버전")).toBeInTheDocument();
    expect(
      screen.getByText("저장소에서 확인하지 못해 비워 둔 항목: 설치와 실행 방법"),
    ).toBeInTheDocument();
    expect(screen.getByText("직접 정할 항목: 상태, 공개 범위")).toBeInTheDocument();
    expect(
      screen.getByText("로컬 프로그램에는 접속 주소가 저장되지 않습니다."),
    ).toBeInTheDocument();
    expect(screen.getByText(/^자동 정리: 초안을 채웠습니다/)).toBeInTheDocument();

    await wait(10_000);
    expect(counts[GET]).toBe(4);
    expect(posts(calls, "/api/programs")).toEqual([]);
  });

  it("등록할 때 계약에 없는 항목을 보내지 않는다", async () => {
    const { calls } = await open({
      [GET]: [done()],
      "POST /api/programs": [() => Response.json(program, { status: 201 })],
      [`GET /api/programs/${program.id}`]: [() => Response.json(program)],
    });
    await start();
    await screen.findByText(/^채운 항목/);
    await user.selectOptions(screen.getByRole("combobox", { name: "상태 필수" }), "운영 중");
    await user.click(button("프로그램 등록"));

    await screen.findByRole("heading", { level: 1, name: program.name });
    const [sent] = posts(calls, "/api/programs");
    // 확인되지 않은 설치 방법(`null`)은 빈 글로 보낸다. `null`이면 서버가 거절한다.
    expect(sent).toMatchObject({
      name: "mytool",
      github_url: URL_A,
      tags: ["사진"],
      install_guide: "",
    });
    expect(sent).not.toHaveProperty("import_job_id");
    expect(sent).not.toHaveProperty("website_url");
  });

  it("연달아 눌러도 한 번만 보낸다", async () => {
    const { calls } = await open({ [GET]: [answer()] });
    await user.type(field("GitHub 주소"), URL_A);
    const startButton = button("자동 정리");
    fireEvent.click(startButton);
    fireEvent.click(startButton);
    await waitFor(() => expect(live()).toHaveTextContent("순서를 기다리는 중"));
    await user.click(button("자동 정리 중…"));
    expect(posts(calls)).toHaveLength(1);
  });

  it("결과를 기다리지 않으면 확인을 멈추고 채우지 않는다", async () => {
    const { counts, router } = await open({ [GET]: [answer(), done()] });
    await start();
    await user.click(await screen.findByRole("button", { name: "결과를 기다리지 않기" }));

    expect(field("GitHub 주소")).toHaveFocus();
    expect(field("GitHub 주소")).not.toHaveAttribute("readonly");
    expect(live()).toHaveTextContent(/^결과를 양식에 채우지 않습니다\./);
    expect(router.state.location.search).toBe("");
    const count = counts[GET];
    await wait(6_000);
    expect(counts[GET]).toBe(count);
    expect(field("이름 필수")).toHaveValue("");
  });

  it("연결이 끊겨도 계속 확인하고, 오래 걸리면 알린다", async () => {
    await open({ [GET]: [answer(), offline, offline, offline, answer({ status: "fetching" })] });
    await start();
    const lost = /^연결이 끊겨 상태를 확인하지 못하고 있습니다\./;
    await waitFor(() => expect(live()).toHaveTextContent("순서를 기다리는 중"));
    await wait(4_500);
    expect(screen.queryByText(lost)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(lost)).toBeInTheDocument());
    await wait(2_500);
    expect(live()).toHaveTextContent("저장소 읽는 중");
    expect(screen.queryByText(lost)).not.toBeInTheDocument();
    expect(screen.queryByText(/^시간이 걸리고 있습니다/)).not.toBeInTheDocument();
    await wait(60_000);
    expect(screen.getByText(/^시간이 걸리고 있습니다/)).toBeInTheDocument();
  });

  it("시작하지 못하면 까닭을 보여 주고 버튼의 초점을 옮기지 않는다", async () => {
    await open({
      [POST]: [
        offline,
        () => errorResponse(400, "GITHUB_URL_INVALID", { github_url: "저장소 오류" }),
      ],
    });
    await user.type(field("GitHub 주소"), URL_A);
    await user.click(button("자동 정리"));
    expect(
      await screen.findByText("다시 눌러 주세요. 이미 시작되었으면 이어서 보여 드립니다."),
    ).toBeInTheDocument();
    expect(button("자동 정리")).toHaveFocus();

    await user.click(button("자동 정리"));
    expect(await screen.findByText("오류: 저장소 오류")).toBeInTheDocument();
    expect(field("GitHub 주소")).toHaveFocus();
  });
});

describe("자동 작성 표시", () => {
  it("설명으로 읽히고, 고치면 없어지고, 다시 정리하면 남은 항목만 바꾼다", async () => {
    await open({
      [POST]: [started(), started(ID_2)],
      [GET]: [done()],
      [GET_2]: [
        done({
          id: ID_2,
          github_url: URL_B,
          draft: { ...draft, name: "other", summary: "다른 소개", version: null, tags: ["다른"] },
        }),
      ],
    });
    await start();
    await screen.findByText(/^채운 항목/);

    expect(field("이름 필수")).toHaveAccessibleDescription("자동 작성");
    expect(field("한 줄 소개 필수")).toHaveAccessibleDescription(
      "자동 작성 목록과 검색에 표시됩니다.",
    );
    expect(screen.getByRole("radiogroup", { name: "종류 필수" })).toHaveAccessibleDescription(
      "자동 작성",
    );
    expect(field("태그")).toHaveAccessibleDescription(/^자동 작성/);

    await user.type(field("이름 필수"), "!");
    expect(field("이름 필수")).toHaveAccessibleDescription("");
    await user.type(field("이름 필수"), "{Backspace}");
    expect(field("이름 필수")).toHaveAccessibleDescription("");
    await user.click(button("사진 삭제"));
    expect(field("태그")).not.toHaveAccessibleDescription(/자동 작성/);
    await user.type(field("태그"), "내 태그{Enter}");

    await user.clear(field("GitHub 주소"));
    await start(URL_B);
    await waitFor(() => expect(field("한 줄 소개 필수")).toHaveValue("다른 소개"));
    expect(field("이름 필수")).toHaveValue("mytool");
    expect(field("버전")).toHaveValue("");
    expect(field("버전")).not.toHaveAccessibleDescription(/자동 작성/);
    expect(screen.getByRole("list", { name: "넣은 태그" })).toHaveTextContent("내 태그");
    expect(field("GitHub 주소")).toHaveValue(URL_B);
  });
});

describe("끝난 뒤", () => {
  it("일부만 채우면 까닭과 다시 시도를 보여 주고, 영역에 있던 초점을 제목으로 옮긴다", async () => {
    const partial: Partial<ImportJob> = {
      status: "partial",
      error_code: "MODELDOCK_TIMEOUT",
      message: "GitHub 기본 정보만 채웠습니다.",
      draft: { ...draft, type: null, description: null, features: [] },
    };
    const { calls } = await open({
      "GET /api/me": [() => Response.json({ ...member, role: "admin" })],
      [POST]: [started(), started(ID_2)],
      [GET]: [answer(partial)],
      [GET_2]: [answer({ id: ID_2 })],
    });
    await start();

    await waitFor(() => expect(live()).toHaveTextContent("GitHub 기본 정보만 채웠습니다."));
    const title = screen.getByRole("heading", { level: 2, name: "GitHub로 초안 만들기" });
    expect(title).toHaveFocus();
    expect(
      screen.getByText("한 줄 소개는 저장소의 설명을 그대로 옮긴 것입니다."),
    ).toBeInTheDocument();
    expect(screen.getByText("직접 정할 항목: 상태, 공개 범위, 종류")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "연동과 한도 설정 열기(새 탭)" })).toHaveAttribute(
      "target",
      "_blank",
    );

    await user.click(button("다시 시도"));
    await waitFor(() => expect(live()).toHaveTextContent("순서를 기다리는 중"));
    expect(posts(calls)).toHaveLength(2);
    expect(title).toHaveFocus();
    expect(screen.queryByText(/^채운 항목/)).not.toBeInTheDocument();
  });

  it.each<[string, Partial<ImportJob>, string[]]>([
    [
      "저장소 없음",
      { error_code: "GITHUB_REPO_NOT_FOUND" },
      ["비공개 저장소라면 본인의 GitHub 토큰이 필요합니다.", "토큰 등록하기(새 탭)"],
    ],
    ["토큰 오류", { error_code: "GITHUB_TOKEN_INVALID" }, ["내 설정 열기(새 탭)"]],
    [
      "호출 한도",
      { error_code: "GITHUB_RATE_LIMITED" },
      ["본인의 GitHub 토큰을 등록하면 호출 한도가 늘어납니다."],
    ],
    [
      "거절",
      { error_code: "GITHUB_FORBIDDEN" },
      ["조직의 저장소라면 토큰 사용이 승인되어 있는지 확인해 주세요."],
    ],
    ["중단", { error_code: "INTERRUPTED" }, []],
  ])("실패: %s", async (_, overrides, texts) => {
    await open({ [GET]: [answer({ status: "failed", message: "실패 문구", ...overrides })] });
    await user.type(field("이름 필수"), "내 이름");
    await start();

    await waitFor(() =>
      expect(live()).toHaveTextContent("자동 정리를 하지 못했습니다. 실패 문구"),
    );
    for (const text of texts) expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(overrides.error_code!))).not.toBeInTheDocument();
    expect(button("다시 시도")).toBeInTheDocument();
    expect(
      screen.getByText("아래에 직접 입력해 등록할 수도 있습니다."),
    ).toBeInTheDocument();
    expect(field("이름 필수")).toHaveValue("내 이름");
    expect(screen.getByText(/^자동 정리: 확인이 필요합니다/)).toBeInTheDocument();
  });

  it("취소되면 알리고 다시 시도할 수 있다", async () => {
    await open({ [GET]: [answer({ status: "cancelled" })] });
    await start();
    await waitFor(() => expect(live()).toHaveTextContent(/^자동 정리가 취소되었습니다\./));
    expect(button("다시 시도")).toBeInTheDocument();
  });

  it("비공개 저장소면 직접 입력하라고 알리고 확인을 멈춘다", async () => {
    const { counts } = await open({
      [GET]: [answer({ status: "awaiting_consent", is_private: true })],
    });
    await start();
    await waitFor(() =>
      expect(live()).toHaveTextContent(
        "비공개 저장소는 아직 자동 정리할 수 없습니다. 직접 입력해 등록해 주세요.",
      ),
    );
    await wait(6_000);
    expect(counts[GET]).toBe(1);
    expect(field("GitHub 주소")).not.toHaveAttribute("readonly");
  });
});

describe("이어 보기", () => {
  it("주소의 작업을 이어서 보고 끝난 작업이면 바로 채운다", async () => {
    const { calls } = await open({ [GET]: [done()] }, `?import=${ID}`);
    await waitFor(() => expect(field("이름 필수")).toHaveValue("mytool"));
    expect(field("GitHub 주소")).toHaveValue(URL_A);
    expect(posts(calls)).toEqual([]);
  });

  it.each([
    ["없는 작업", () => errorResponse(404, "NOT_FOUND")],
    ["다시 정리용 작업", done({ program_id: program.id })],
  ])("%s이면 알리고 주소에서 지운다", async (_, response) => {
    const { router } = await open({ [GET]: [response] }, `?import=${ID}`);
    await waitFor(() =>
      expect(live()).toHaveTextContent(
        "자동 정리 결과를 찾을 수 없습니다. 다시 정리해 주세요.",
      ),
    );
    await waitFor(() => expect(router.state.location.search).toBe(""));
    expect(field("이름 필수")).toHaveValue("");
    expect(field("GitHub 주소")).not.toHaveAttribute("readonly");
  });

  it("같은 저장소가 진행 중이면 알리지 않고 이어서 본다", async () => {
    await open({ [POST]: [inProgress], [GET]: [answer({ status: "summarizing" }), done()] });
    await start("https://github.com/Example/MyTool.git");
    await waitFor(() => expect(field("이름 필수")).toHaveValue("mytool"));
  });

  it("다른 저장소가 진행 중이면 알리고 끝날 때까지 확인하되 채우지 않는다", async () => {
    const { router } = await open({
      [POST]: [inProgress],
      [GET]: [answer({ status: "summarizing" }), answer({ status: "summarizing" }), done()],
    });
    await start(URL_B);
    await waitFor(() =>
      expect(live()).toHaveTextContent(
        `앞서 시작한 ${URL_A} 정리가 아직 끝나지 않았습니다. 한 번에 하나씩만 할 수 있습니다.`,
      ),
    );
    await wait(4_000);
    expect(live()).toHaveTextContent("앞선 정리가 끝났습니다. '자동 정리'를 다시 눌러 주세요.");
    expect(field("이름 필수")).toHaveValue("");
    expect(router.state.location.search).toBe("");
  });

  it("진행 중인 작업을 읽지 못하면 서버의 문구만 보여 준다", async () => {
    await open({ [POST]: [inProgress], [GET]: [() => errorResponse(404, "NOT_FOUND")] });
    await start();
    await waitFor(() =>
      expect(live()).toHaveTextContent(/^이미 진행 중인 자동 정리가 있습니다\./),
    );
    expect(screen.queryByText(/^오류 번호/)).not.toBeInTheDocument();
  });

  it("로그인이 끝났다가 돌아오면 표시까지 되살리고 다시 채우지 않는다", async () => {
    const signedIn = () => Response.json(member);
    await open({
      "GET /api/me": [signedIn, signedIn, () => errorResponse(401, "UNAUTHENTICATED")],
      "POST /api/auth/login": [signedIn],
      [GET]: [done()],
    });
    await start();
    await screen.findByText(/^채운 항목/);
    await user.clear(field("한 줄 소개 필수"));
    act(() => {
      window.dispatchEvent(new Event("visibilitychange"));
    });

    await screen.findByRole("heading", { level: 1, name: "로그인" });
    await user.type(screen.getByLabelText("이메일"), "user@example.com");
    await user.type(screen.getByLabelText("비밀번호"), "pw{Enter}");

    await screen.findByRole("heading", { level: 1, name: "프로그램 등록" });
    await screen.findByText(/^채운 항목/);
    expect(field("이름 필수")).toHaveAccessibleDescription("자동 작성");
    expect(field("한 줄 소개 필수")).toHaveValue("");
    expect(field("한 줄 소개 필수")).toHaveAccessibleDescription("목록과 검색에 표시됩니다.");
  });
});

it.each([
  ["정리하는 중", answer({ status: "summarizing" })],
  ["채운 뒤", done()],
])("%s에 다른 탭에서 회원이 바뀌면 이전 회원의 입력과 초안을 남기지 않는다", async (_, response) => {
  const signedIn = () => Response.json(member);
  let switched = false;
  await open({
    "GET /api/me": [
      () => (switched ? Response.json({ ...member, id: ID_2, name: "다른 회원" }) : signedIn()),
    ],
    [GET]: [() => (switched ? errorResponse(404, "NOT_FOUND") : response())],
  });
  await user.type(field("이름 필수"), "이전 회원의 입력");
  await start();
  await waitFor(() =>
    expect(live()).toHaveTextContent(/^(정리하는 중|초안을 채웠습니다\..*)$/),
  );

  switched = true;
  act(() => {
    window.dispatchEvent(new Event("visibilitychange"));
  });
  await waitFor(() => expect(field("이름 필수")).toHaveValue(""));
  await wait(4_000);
  expect(field("이름 필수")).toHaveValue("");
  expect(field("한 줄 소개 필수")).toHaveValue("");
  expect(field("GitHub 주소")).toHaveValue("");
  expect(screen.queryByText(/^채운 항목/)).not.toBeInTheDocument();
});

it("상태 확인이 404면 창으로 돌아오지 않아도 바뀐 회원의 화면으로 바꾼다", async () => {
  let switched = false;
  await open({
    "GET /api/me": [
      () =>
        Response.json(switched ? { ...member, id: ID_2, name: "다른 회원" } : member),
    ],
    [GET]: [
      () =>
        switched
          ? errorResponse(404, "NOT_FOUND")
          : Response.json(job({ status: "summarizing" })),
    ],
  });
  await user.type(field("이름 필수"), "이전 회원의 입력");
  await start();
  await waitFor(() => expect(live()).toHaveTextContent("정리하는 중"));

  switched = true;
  await wait(2_000);
  await waitFor(() => expect(field("이름 필수")).toHaveValue(""));
  expect(field("GitHub 주소")).toHaveValue("");
  expect(screen.queryByText(member.name)).not.toBeInTheDocument();
  expect(screen.getAllByText("다른 회원").length).toBeGreaterThan(0);
});

describe("정리가 끝난 뒤 지운 GitHub 주소", () => {
  const endings: [string, () => Response][] = [
    ["succeeded", done()],
    ["failed", answer({ status: "failed", error_code: "INTERNAL_ERROR", message: "실패" })],
    ["awaiting_consent", answer({ status: "awaiting_consent", is_private: true })],
  ];
  const finish = () =>
    waitFor(() => expect(field("GitHub 주소")).not.toHaveAttribute("readonly"));

  it.each(endings)("%s: 되살리지 않고 주소 없이 등록한다", async (_, response) => {
    const { calls } = await open({
      [GET]: [response],
      "POST /api/programs": [() => errorResponse(500, "INTERNAL_ERROR")],
    });
    await start();
    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    await finish();

    await user.clear(field("GitHub 주소"));
    await user.click(screen.getByRole("radio", { name: /^앱/ }));
    await user.click(screen.getByRole("radio", { name: /^로컬 프로그램/ }));
    expect(field("GitHub 주소")).toHaveValue("");

    for (const name of ["이름 필수", "한 줄 소개 필수"]) {
      await user.clear(field(name));
      await user.type(field(name), "직접 입력");
    }
    await user.selectOptions(screen.getByRole("combobox", { name: /^상태/ }), "operating");
    await user.click(screen.getByRole("radio", { name: /^전체 공개/ }));
    await user.click(button("프로그램 등록"));
    await waitFor(() => expect(posts(calls, "/api/programs")).toHaveLength(1));
    expect(posts(calls, "/api/programs")[0]).toMatchObject({
      github_url: null,
      visibility: "public",
    });
  });

  it.each(endings)("%s: 로그인하고 돌아와도 되살리지 않는다", async (_, response) => {
    const signedIn = () => Response.json(member);
    const { counts } = await open({
      "GET /api/me": [signedIn, signedIn, () => errorResponse(401, "UNAUTHENTICATED")],
      "POST /api/auth/login": [signedIn],
      [GET]: [response],
    });
    await start();
    await waitFor(() => expect(counts[GET]).toBe(1));
    await finish();
    await user.clear(field("GitHub 주소"));
    act(() => {
      window.dispatchEvent(new Event("visibilitychange"));
    });

    await screen.findByRole("heading", { level: 1, name: "로그인" });
    await user.type(screen.getByLabelText("이메일"), "user@example.com");
    await user.type(screen.getByLabelText("비밀번호"), "pw{Enter}");
    await screen.findByRole("heading", { level: 1, name: "프로그램 등록" });
    await finish();
    await user.click(screen.getByRole("radio", { name: /^앱/ }));
    expect(field("GitHub 주소")).toHaveValue("");
  });
});

it.each([
  [
    "awaiting_consent",
    answer({ status: "awaiting_consent", is_private: true }),
    "비공개 저장소는 아직 자동 정리할 수 없습니다.",
  ],
  [
    "GitHub 오류의 failed",
    answer({ status: "failed", error_code: "GITHUB_REPO_NOT_FOUND", message: "저장소 없음" }),
    "자동 정리를 하지 못했습니다. 저장소 없음",
  ],
])("정리하는 중에 바로 %s로 바뀌어도 그 결과를 보여 준다", async (_, response, text) => {
  const { counts } = await open({ [GET]: [answer({ status: "summarizing" }), response] });
  await start();
  await waitFor(() => expect(live()).toHaveTextContent("정리하는 중"));
  await wait(2_000);
  await waitFor(() => expect(live()).toHaveTextContent(text));
  expect(field("GitHub 주소")).not.toHaveAttribute("readonly");
  await wait(4_000);
  expect(counts[GET]).toBe(2);
});

it("수정 화면에는 자동 정리가 없고 주소가 제자리에 있다", async () => {
  stubApi({
    "GET /api/me": [() => Response.json(member)],
    [`GET /api/programs/${program.id}`]: [() => Response.json(program)],
  });
  renderApp(`/programs/${program.id}/edit?import=${ID}`);
  await screen.findByRole("heading", { level: 1, name: "프로그램 수정" });
  expect(screen.queryByRole("button", { name: "자동 정리" })).not.toBeInTheDocument();
  const details = within(screen.getByRole("region", { name: "분류와 추가 정보" }));
  expect(details.getByRole("textbox", { name: "GitHub 주소" })).toBeInTheDocument();
});
