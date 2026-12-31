import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";

import type { ImportDraft, ImportJob } from "../features/imports/import-job";
import type { ReadmeResult } from "../features/imports/readme-draft";
import type { Program } from "../features/programs/program";
import { errorResponse, member, preloadPages, program, renderApp, stubApi } from "../test-utils";

beforeAll(() => preloadPages());

const ID = "0193f5a0-4444-7000-8000-000000000001";
const ID_2 = "0193f5a0-4444-7000-8000-000000000002";
const URL_A = "https://github.com/example/mytool";
const DETAIL = `/programs/${program.id}`;
const PATH = `${DETAIL}/reimport`;
const GET_PROGRAM = `GET /api${DETAIL}`;
const PATCH = `PATCH /api${DETAIL}`;
const POST = "POST /api/imports";
const GET_JOB = `GET /api/imports/${ID}`;

const saved: Program = { ...program, github_url: URL_A };
const draft: ImportDraft = {
  name: "mytool",
  type: "local",
  summary: "새 소개",
  description: "## 소개\n<img src=x onerror=alert(1)> [x](javascript:alert(1))",
  features: program.features,
  tech_stack: ["Python"],
  install_guide: null,
  usage_guide: null,
  tags: ["정리", "사진"],
  version: null,
  website_url: null,
};
const job = (overrides: Partial<ImportJob> = {}): ImportJob => ({
  id: ID,
  status: "succeeded",
  github_url: URL_A,
  program_id: program.id,
  is_private: false,
  error_code: null,
  message: null,
  retry_at: null,
  draft,
  created_at: "2026-12-26T01:00:00.000Z",
  finished_at: null,
  ...overrides,
});
const answerJob =
  (overrides: Partial<ImportJob> = {}) =>
  () =>
    Response.json(job(overrides));
const answerProgram =
  (overrides: Partial<Program> = {}) =>
  () =>
    Response.json({ ...saved, ...overrides });
const started = () =>
  Response.json({ id: ID, status: "queued", remaining_today: 18 }, { status: 202 });
const offline = () => Promise.reject<Response>(new TypeError("Failed to fetch"));

const button = (name: string) => screen.getByRole("button", { name });
const row = (name: string) => screen.getByRole("checkbox", { name: `${name} 바꾸기` });
const queryRow = (name: string) => screen.queryByRole("checkbox", { name: `${name} 바꾸기` });
const rowNames = () =>
  screen.getAllByRole("checkbox").map((box) => box.closest("label")!.textContent);
const panel = () => within(screen.getByRole("region", { name: "자동 정리" }));
const live = () => panel().getByRole("status");
const heading = (name: string) => screen.findByRole("heading", { level: 2, name });

type Calls = ReturnType<typeof stubApi>["calls"];
const bodies = (calls: Calls, method: string, path: string) =>
  calls
    .filter(([sent, init]) => sent === path && init?.method === method)
    .map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);
const patches = (calls: Calls) => bodies(calls, "PATCH", `/api${DETAIL}`);

async function open(answers: Parameters<typeof stubApi>[0] = {}, search = "") {
  const stub = stubApi({
    "GET /api/me": [() => Response.json(member)],
    [GET_PROGRAM]: [answerProgram()],
    [POST]: [started],
    [GET_JOB]: [answerJob()],
    ...answers,
  });
  const app = renderApp(`${PATH}${search}`);
  await screen.findByRole("heading", { level: 1 });
  return { ...stub, ...app };
}

/** 끝난 작업의 비교를 바로 연다. */
async function compare(answers: Parameters<typeof stubApi>[0] = {}) {
  const app = await open(answers, `?job=${ID}`);
  await screen.findByRole("button", { name: "고른 항목 적용" });
  return app;
}

describe("들어가기와 시작", () => {
  it.each([
    ["GitHub 주소가 있는 프로그램", {}],
    ["GitHub 주소가 없는 프로그램", { github_url: null }],
    ["관리자가 연 남의 프로그램", { github_url: null, is_owner: false }],
  ])("상세의 버튼은 고칠 수 있으면 있다: %s", async (_, overrides) => {
    stubApi({
      "GET /api/me": [() => Response.json(member)],
      [GET_PROGRAM]: [answerProgram(overrides)],
    });
    renderApp(DETAIL);
    expect(await screen.findByRole("link", { name: "다시 정리" })).toHaveAttribute("href", PATH);
  });

  it("고칠 수 없으면 버튼이 없다", async () => {
    stubApi({
      "GET /api/me": [() => Response.json(member)],
      [GET_PROGRAM]: [answerProgram({ can_edit: false })],
    });
    renderApp(DETAIL);
    await screen.findByRole("heading", { level: 1, name: "MyTool" });
    expect(screen.queryByRole("link", { name: "다시 정리" })).not.toBeInTheDocument();
  });

  it("열기만 해서는 시작하지 않고, 누르면 프로그램과 저장된 주소를 보내고 끝나면 비교한다", async () => {
    const { calls, counts, router } = await open();
    expect(screen.getByRole("heading", { level: 1, name: "다시 정리" })).toBeInTheDocument();
    expect(screen.getByText(URL_A)).toBeInTheDocument();
    expect(screen.getByText("오늘 20회 중 19회 남음")).toBeInTheDocument();
    expect(screen.queryByText(/^관리자 본인의/)).not.toBeInTheDocument();
    expect(bodies(calls, "POST", "/api/imports")).toEqual([]);

    const before = counts[GET_PROGRAM];
    await userEvent.click(button("정리 시작"));

    expect(await heading("달라진 항목 3개")).toHaveFocus();
    expect(bodies(calls, "POST", "/api/imports")).toEqual([
      { github_url: URL_A, program_id: program.id },
    ]);
    expect(router.state.location.search).toBe(`?job=${ID}`);
    expect(router.state.historyAction).toBe("REPLACE");
    expect(counts[GET_PROGRAM]).toBe(before! + 1);
    expect(screen.queryByRole("button", { name: "정리 시작" })).not.toBeInTheDocument();
  });

  it("진행 중에는 머물러 달라고 하고, 기다리지 않는 버튼은 없다", async () => {
    await open({ [GET_JOB]: [answerJob({ status: "summarizing", draft: null })] }, `?job=${ID}`);
    await waitFor(() => expect(live()).toHaveTextContent("정리하는 중"));
    expect(screen.getByText("정리하는 동안 이 화면에 머물러 주세요.")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "결과를 기다리지 않기" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("관리자가 남의 프로그램을 열면 관리자의 토큰을 쓴다고 알린다", async () => {
    await open({ [GET_PROGRAM]: [answerProgram({ is_owner: false })] });
    expect(
      screen.getByText("관리자 본인의 GitHub 토큰으로 읽습니다. 소유자의 토큰은 쓰지 않습니다."),
    ).toBeInTheDocument();
  });

  it("GitHub 주소가 없으면 README.md 영역만 있고, 주소의 작업도 읽지 않는다", async () => {
    const { counts } = await open(
      { [GET_PROGRAM]: [answerProgram({ github_url: null })] },
      `?job=${ID}`,
    );
    expect(
      screen.getByText(/^등록된 GitHub 주소가 없어 README\.md로만 정리할 수 있습니다\./),
    ).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "자동 정리" })).not.toBeInTheDocument();
    expect(button("README.md 고르기")).toHaveAttribute("aria-disabled", "false");
    expect(screen.getByText("오늘 20회 중 19회 남음")).toBeInTheDocument();
    expect(counts[GET_JOB]).toBeUndefined();
  });

  it.each([
    ["볼 수만 있으면 403", answerProgram({ can_edit: false }), "이 페이지를 볼 권한이 없습니다"],
    ["볼 수 없으면 404", () => errorResponse(404, "NOT_FOUND"), "페이지를 찾을 수 없습니다"],
  ])("%s 화면이다", async (_, answer, title) => {
    await open({ [GET_PROGRAM]: [answer] });
    expect(await screen.findByRole("heading", { level: 1, name: title })).toBeInTheDocument();
  });

  it.each([
    ["없는 작업", () => errorResponse(404, "NOT_FOUND")],
    ["다른 프로그램의 작업", answerJob({ program_id: "0193f5a0-2222-7000-8000-000000000009" })],
    ["새 등록용 작업", answerJob({ program_id: null })],
  ])("주소의 작업이 %s이면 시작 화면으로 돌아간다", async (_, answer) => {
    const { router } = await open({ [GET_JOB]: [answer] }, `?job=${ID}`);
    await waitFor(() =>
      expect(live()).toHaveTextContent(
        "자동 정리 결과를 찾을 수 없습니다. 다시 정리해 주세요.",
      ),
    );
    expect(router.state.location.search).toBe("");
    expect(button("정리 시작")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("저장된 주소가 달라졌으면 까닭과 수정 화면으로 가는 길을 보여 주고, 새 주소로 다시 시작한다", async () => {
    const moved = "https://github.com/example/moved";
    const { calls } = await open({
      [GET_PROGRAM]: [answerProgram(), answerProgram({ github_url: moved })],
      [POST]: [
        () => errorResponse(422, "VALIDATION_ERROR", { github_url: "저장된 주소와 다릅니다." }),
        started,
      ],
    });
    await userEvent.click(button("정리 시작"));
    await waitFor(() => expect(live()).toHaveTextContent("저장된 주소와 다릅니다."));
    expect(panel().getByRole("link", { name: "수정 화면으로" })).toBeInTheDocument();
    expect(await screen.findByText(moved)).toBeInTheDocument();
    await userEvent.click(button("정리 시작"));
    await waitFor(() =>
      expect(bodies(calls, "POST", "/api/imports").at(-1)).toMatchObject({ github_url: moved }),
    );
  });

  it("동의하지 않으면 요청 없이 상세로 간다", async () => {
    const { calls, router } = await open(
      { [GET_JOB]: [answerJob({ status: "awaiting_consent", is_private: true, draft: null })] },
      `?job=${ID}`,
    );
    await userEvent.click(await screen.findByRole("button", { name: "동의하지 않고 돌아가기" }));
    await screen.findByRole("heading", { level: 1, name: "MyTool" });
    expect(router.state.location.pathname).toBe(DETAIL);
    expect(calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });

  it("실패하면 다시 시도만 두고, 직접 등록하라는 말은 하지 않는다", async () => {
    await open(
      {
        [GET_JOB]: [
          answerJob({
            status: "failed",
            draft: null,
            error_code: "GITHUB_FORBIDDEN",
            message: "읽지 못했습니다.",
          }),
        ],
      },
      `?job=${ID}`,
    );
    expect(await screen.findByRole("button", { name: "다시 시도" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "정리 시작" })).not.toBeInTheDocument();
    expect(screen.queryByText(/등록할 수도 있습니다/)).not.toBeInTheDocument();
  });
});

describe("이미 진행 중인 작업", () => {
  const inProgress = () =>
    Response.json(
      {
        error: {
          code: "IMPORT_IN_PROGRESS",
          message: "이미 진행 중입니다.",
          fields: {},
          details: { import_id: ID },
          request_id: "req-1",
        },
      },
      { status: 409 },
    );

  it("같은 프로그램이면 주소가 달라도 이어서 본다", async () => {
    await open({
      [POST]: [inProgress],
      [GET_JOB]: [answerJob({ github_url: "https://github.com/example/renamed" })],
    });
    await userEvent.click(button("정리 시작"));
    await heading("달라진 항목 4개");
    expect(row("GitHub 주소")).toHaveAccessibleDescription(
      /저장소 이름이 바뀌었거나 저장된 주소가 수정되었을 수 있습니다\./,
    );
  });

  it("다른 프로그램의 정리면 그 정리를 새 탭으로 여는 링크를 둔다", async () => {
    const other = "0193f5a0-2222-7000-8000-000000000009";
    await open({
      [POST]: [inProgress],
      [GET_JOB]: [answerJob({ program_id: other })],
    });
    await userEvent.click(button("정리 시작"));
    await waitFor(() =>
      expect(live()).toHaveTextContent(
        "앞선 정리가 끝났습니다. '정리 시작'을 다시 눌러 주세요.",
      ),
    );
    const link = screen.getByRole("link", { name: "그 정리 보기(새 탭)" });
    expect(link).toHaveAttribute("href", `/programs/${other}/reimport?job=${ID}`);
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("새 등록용 정리면 링크가 없다", async () => {
    await open({ [POST]: [inProgress], [GET_JOB]: [answerJob({ program_id: null })] });
    await userEvent.click(button("정리 시작"));
    await waitFor(() => expect(live()).toHaveTextContent(/^앞선 정리가 끝났습니다/));
    expect(screen.queryByRole("link", { name: /그 정리 보기/ })).not.toBeInTheDocument();
  });
});

describe("비교", () => {
  it("달라진 항목만 두 값을 나란히 보여 주고, 아무것도 고르지 않은 채 시작한다", async () => {
    await compare();
    expect(rowNames()).toEqual(["이름 바꾸기", "한 줄 소개 바꾸기", "상세 소개 바꾸기"]);
    for (const box of screen.getAllByRole("checkbox")) expect(box).not.toBeChecked();
    expect(row("한 줄 소개")).toHaveAccessibleDescription(
      `기존 ${program.summary} 새 초안 새 소개`,
    );
    expect(row("상세 소개")).toHaveAccessibleDescription(/^기존 비어 있음 새 초안 ## 소개/);
    expect(
      screen.getByText("저장소에서 확인하지 못해 그대로 두는 항목: 설치와 실행 방법, 버전"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /모두 선택/ })).not.toBeInTheDocument();
    // 원문 글자로만 보여 준다.
    const item = screen.getByRole("region", { name: "상세 소개" });
    expect(item.querySelector("img, a")).toBeNull();
    expect(item).toHaveTextContent("<img src=x onerror=alert(1)> [x](javascript:alert(1))");
  });

  it("달라진 것이 없으면 적용 버튼이 없다", async () => {
    await open(
      {
        [GET_JOB]: [
          answerJob({ draft: { ...draft, name: "MyTool", summary: saved.summary, description: null } }),
        ],
      },
      `?job=${ID}`,
    );
    expect(await heading("달라진 항목이 없습니다.")).toHaveFocus();
    expect(screen.queryByRole("button", { name: "고른 항목 적용" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "프로그램으로 돌아가기" })).toHaveLength(2);
  });

  it("일부만 정리했으면 까닭과 다시 시도를 두고, 다시 시작하지 못해도 비교와 선택을 남긴다", async () => {
    const usedUp = { remaining_today: 0, daily_limit: 20 };
    await compare({
      "GET /api/me": [() => Response.json({ ...member, imports: usedUp })],
      [GET_JOB]: [
        answerJob({ status: "partial", error_code: "MODELDOCK_TIMEOUT", message: "일부입니다." }),
      ],
      [POST]: [() => errorResponse(429, "IMPORT_DAILY_LIMIT")],
    });
    expect(live()).toHaveTextContent("일부입니다.");
    expect(
      screen.getByText(
        "한 줄 소개, 기술 스택, 태그는 GitHub의 정보를 그대로 옮긴 것입니다.",
      ),
    ).toBeInTheDocument();
    await userEvent.click(row("이름"));
    await userEvent.click(button("다시 시도"));
    await waitFor(() => expect(live()).toHaveTextContent("IMPORT_DAILY_LIMIT 문구"));
    expect(row("이름")).toBeChecked();
  });

  it("지금 내용을 읽지 못하면 정리를 다시 하지 않고 다시 읽는다", async () => {
    const { calls } = await open(
      {
        [GET_PROGRAM]: [
          answerProgram(),
          () => errorResponse(500, "INTERNAL_ERROR"),
          () => errorResponse(500, "INTERNAL_ERROR"),
          answerProgram(),
        ],
      },
      `?job=${ID}`,
    );
    // 저절로 한 번 더 읽는 데 1초가 걸린다.
    const alert = await screen.findByRole("alert");
    await userEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
    expect(await heading("달라진 항목 3개")).toHaveFocus();
    expect(calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });
});

describe("종류를 바꿀 때", () => {
  const website: ImportDraft = {
    ...draft,
    type: "website",
    website_url: "https://example.com",
    install_guide: "새 설치",
  };

  it("고른 종류로 비교를 다시 정하고, 접속 주소와 지워지는 값을 확인받는다", async () => {
    const { calls } = await compare({
      [GET_JOB]: [answerJob({ draft: website })],
      [PATCH]: [answerProgram({ type: "website" })],
    });
    expect(queryRow("접속 주소")).not.toBeInTheDocument();
    await userEvent.click(row("설치와 실행 방법"));
    await userEvent.click(row("종류"));
    expect(row("종류")).toHaveFocus();
    expect(queryRow("설치와 실행 방법")).not.toBeInTheDocument();
    expect(
      screen.getByText(
        "접속 주소를 비교에 더했습니다. 설치와 실행 방법을 비교에서 뺐습니다.",
      ),
    ).toHaveAttribute("role", "status");
    expect(row("종류")).toHaveAccessibleDescription(
      /적용하면 지원 OS, 설치와 실행 방법이 지워집니다\./,
    );

    await userEvent.click(button("고른 항목 적용"));
    expect(row("접속 주소")).toHaveFocus();
    expect(row("접속 주소")).toHaveAccessibleDescription(
      /웹사이트로 바꾸려면 접속 주소도 함께 골라 주세요\./,
    );
    await userEvent.click(row("접속 주소"));
    await userEvent.click(button("고른 항목 적용"));
    const dialog = screen.getByRole("dialog", { name: "종류를 바꿔 적용할까요?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "취소" }));
    expect(button("고른 항목 적용")).toHaveFocus();
    expect(patches(calls)).toEqual([]);

    await userEvent.click(button("고른 항목 적용"));
    await userEvent.click(button("바꿔서 적용"));
    await screen.findByText("고른 항목 2개를 적용했습니다.");
    expect(patches(calls)).toEqual([
      {
        type: "website",
        website_url: "https://example.com",
        import_job_id: ID,
        expected_updated_at: saved.updated_at,
      },
    ]);
  });

  it("접속 주소가 없으면 종류를 고를 수 없고 수정 화면으로 보낸다", async () => {
    await compare({ [GET_JOB]: [answerJob({ draft: { ...website, website_url: null } })] });
    expect(row("종류")).toBeDisabled();
    expect(row("종류")).toHaveAccessibleDescription(
      /접속 주소가 없어 여기서는 웹사이트로 바꿀 수 없습니다\./,
    );
    expect(screen.getByRole("link", { name: "수정 화면으로" })).toBeInTheDocument();
    // 막힌 상자를 건너뛴다.
    await userEvent.click(button("고른 항목 적용"));
    expect(row("이름")).toHaveFocus();
  });
});

describe("적용", () => {
  it("고른 것이 없으면 보내지 않고 첫 상자로 간다", async () => {
    const { calls } = await compare();
    await userEvent.click(button("고른 항목 적용"));
    expect(screen.getByText("바꿀 항목을 골라 주세요.")).toHaveAttribute("role", "status");
    expect(row("이름")).toHaveFocus();
    expect(patches(calls)).toEqual([]);
  });

  it("고른 항목만 한 번 보내고 상세에서 알린다", async () => {
    const { calls, router } = await compare({
      [GET_PROGRAM]: [
        answerProgram(),
        answerProgram({ updated_at: "2026-12-26T09:00:00.000Z" }),
      ],
      [PATCH]: [answerProgram({ name: "mytool" })],
    });
    await userEvent.click(row("이름"));
    await userEvent.click(row("한 줄 소개"));
    await userEvent.click(row("한 줄 소개"));
    expect(screen.getByText("1개를 골랐습니다.")).toBeInTheDocument();
    const apply = button("고른 항목 적용");
    fireEvent.click(apply);
    fireEvent.click(apply);
    await screen.findByText("고른 항목 1개를 적용했습니다.");
    // 비교할 때 다시 읽은 시각과, 비교한 작업을 보낸다.
    expect(patches(calls)).toEqual([
      {
        name: "mytool",
        import_job_id: ID,
        expected_updated_at: "2026-12-26T09:00:00.000Z",
      },
    ]);
    expect(router.state.location).toMatchObject({ pathname: DETAIL, search: "" });
    expect(router.state.historyAction).toBe("REPLACE");
  });

  it("그사이 바뀌었으면 비교를 새로 만들고, 바뀐 항목의 선택만 풀고, 다시 보내지 않는다", async () => {
    const latest = { summary: "남이 고친 소개", updated_at: "2026-12-26T10:00:00.000Z" };
    const { calls } = await compare({
      [GET_PROGRAM]: [answerProgram(), answerProgram(), answerProgram(latest)],
      [PATCH]: [() => errorResponse(409, "EDIT_CONFLICT"), answerProgram({ name: "mytool" })],
    });
    await userEvent.click(row("이름"));
    await userEvent.click(row("한 줄 소개"));
    await userEvent.click(button("고른 항목 적용"));

    const notice = await screen.findByText(/^그 사이에 다른 곳에서 내용이 바뀌었습니다\./);
    expect(notice).toHaveFocus();
    expect(row("이름")).toBeChecked();
    expect(row("한 줄 소개")).not.toBeChecked();
    expect(row("한 줄 소개")).toHaveAccessibleDescription(/^방금 바뀜 기존 남이 고친 소개/);
    expect(row("이름")).not.toHaveAccessibleDescription(/방금 바뀜/);
    expect(patches(calls)).toHaveLength(1);

    await userEvent.click(button("고른 항목 적용"));
    await screen.findByText("고른 항목 1개를 적용했습니다.");
    expect(patches(calls)[1]).toEqual({
      name: "mytool",
      import_job_id: ID,
      expected_updated_at: latest.updated_at,
    });
  });

  it("응답을 잃었지만 적용됐으면 성공으로 보고, 아니면 선택을 남긴다", async () => {
    const { calls } = await compare({
      [GET_PROGRAM]: [
        answerProgram(),
        answerProgram(),
        answerProgram(),
        answerProgram({ name: "mytool" }),
      ],
      [PATCH]: [offline],
    });
    await userEvent.click(row("이름"));
    await userEvent.click(button("고른 항목 적용"));
    expect(await screen.findByRole("alert")).toHaveFocus();
    expect(row("이름")).toBeChecked();
    await userEvent.click(button("고른 항목 적용"));
    await screen.findByText("고른 항목 1개를 적용했습니다.");
    expect(patches(calls)).toHaveLength(2);
  });

  const duplicate = () =>
    Response.json(
      {
        error: {
          code: "DUPLICATE_GITHUB_URL",
          message: "겹칩니다.",
          fields: {},
          details: {
            programs: [{ id: ID_2, name: "다른 것", type: "local", owner: { name: "홍길동" } }],
          },
          request_id: "req-1",
        },
      },
      { status: 409 },
    );
  const renamed = answerJob({ github_url: "https://github.com/example/renamed", is_private: true });

  it("겹치는 주소와 비공개 내용을 차례로 확인받아 함께 보낸다", async () => {
    const { calls } = await compare({
      [GET_PROGRAM]: [answerProgram({ visibility: "public" })],
      [GET_JOB]: [renamed],
      [PATCH]: [
        duplicate,
        () => errorResponse(409, "PRIVATE_SOURCE_CONFIRM_REQUIRED"),
        () => errorResponse(409, "PRIVATE_SOURCE_CONFIRM_REQUIRED"),
        answerProgram(),
      ],
    });
    await userEvent.click(row("GitHub 주소"));
    await userEvent.click(button("고른 항목 적용"));
    await userEvent.click(await screen.findByRole("button", { name: "그래도 적용" }));
    const dialog = await screen.findByRole("dialog", {
      name: "비공개 저장소의 내용을 더할까요?",
    });
    expect(dialog).toHaveTextContent(
      "이 프로그램은 전체 공개입니다. 적용하면 로그인하지 않은 사람도 비공개 저장소에서 정리한 내용을 볼 수 있습니다.",
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "취소" }));
    expect(button("고른 항목 적용")).toHaveFocus();
    expect(row("GitHub 주소")).toBeChecked();

    // 확인은 다음 저장에 이어 쓰지 않는다.
    await userEvent.click(button("고른 항목 적용"));
    await userEvent.click(await screen.findByRole("button", { name: "확인하고 적용" }));
    await screen.findByText("고른 항목 1개를 적용했습니다.");
    const [first, second, third, last] = patches(calls);
    expect(first).toEqual({
      github_url: "https://github.com/example/renamed",
      import_job_id: ID,
      expected_updated_at: saved.updated_at,
    });
    expect(second).toEqual({ ...first, confirm_duplicate: true });
    expect(third).toEqual(first);
    expect(last).toEqual({ ...first, confirm_private_source: true });
  });

  it("남의 비공개 프로그램이면 소유자가 보게 된다고 확인받는다", async () => {
    const { calls } = await compare({
      [GET_PROGRAM]: [answerProgram({ visibility: "private", is_owner: false })],
      [GET_JOB]: [answerJob({ is_private: true })],
      [PATCH]: [
        () => errorResponse(409, "PRIVATE_SOURCE_CONFIRM_REQUIRED"),
        answerProgram({ is_owner: false }),
      ],
    });
    await userEvent.click(row("한 줄 소개"));
    await userEvent.click(button("고른 항목 적용"));
    const dialog = await screen.findByRole("dialog", {
      name: "비공개 저장소의 내용을 더할까요?",
    });
    expect(dialog).toHaveTextContent(
      "내 GitHub 토큰으로 읽은 비공개 저장소에서 정리한 내용을 소유자도 볼 수 있습니다.",
    );
    expect(dialog).not.toHaveTextContent("로그인한 회원");
    await userEvent.click(within(dialog).getByRole("button", { name: "확인하고 적용" }));
    await screen.findByText("고른 항목 1개를 적용했습니다.");
    expect(patches(calls).map((body) => body.confirm_private_source)).toEqual([undefined, true]);
  });

  it("그사이 지워진 프로그램이면 그렇게 알린 채로 둔다", async () => {
    const { counts, router } = await compare({
      // 프로그램이 지워진 뒤에는 작업의 `program_id`가 비어 온다.
      [GET_JOB]: [answerJob(), answerJob({ program_id: null })],
      [PATCH]: [
        async () => {
          // 바로 답하면 적용하는 동안의 화면이 그려지지 않는다.
          await new Promise((resolve) => setTimeout(resolve, 50));
          return errorResponse(404, "NOT_FOUND");
        },
      ],
    });
    await userEvent.click(row("한 줄 소개"));
    await userEvent.click(button("고른 항목 적용"));
    const message = "삭제되었거나 볼 수 없는 프로그램입니다.";
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(message));
    // 뒤늦게 다시 읽어 바꾸지 않는지 본다.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(screen.queryByRole("button", { name: "정리 시작" })).not.toBeInTheDocument();
    expect(router.state.location.search).toBe(`?job=${ID}`);
    expect(counts[GET_JOB]).toBe(1);
  });

  it("겹치면 GitHub 주소의 선택만 풀 수 있다", async () => {
    await compare({ [GET_JOB]: [renamed], [PATCH]: [duplicate] });
    await userEvent.click(row("이름"));
    await userEvent.click(row("GitHub 주소"));
    await userEvent.click(button("고른 항목 적용"));
    await userEvent.click(
      await screen.findByRole("button", { name: "GitHub 주소는 바꾸지 않기" }),
    );
    expect(row("GitHub 주소")).not.toBeChecked();
    expect(row("GitHub 주소")).toHaveFocus();
    expect(row("이름")).toBeChecked();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("서버의 오류는 그 항목에, 비교에 없는 항목이면 알림에 보여 준다", async () => {
    await compare({
      [PATCH]: [
        () => errorResponse(422, "VALIDATION_ERROR", { summary: "서버의 이유" }),
        () => errorResponse(422, "VALIDATION_ERROR", { import_job_id: "작업이 없습니다." }),
        () => errorResponse(404, "NOT_FOUND"),
        () => errorResponse(403, "FORBIDDEN"),
      ],
    });
    await userEvent.click(row("한 줄 소개"));
    await userEvent.click(button("고른 항목 적용"));
    await waitFor(() => expect(row("한 줄 소개")).toHaveFocus());
    expect(row("한 줄 소개")).toHaveAccessibleDescription(/^오류: 서버의 이유/);
    for (const message of [
      "작업이 없습니다.",
      "삭제되었거나 볼 수 없는 프로그램입니다.",
      "FORBIDDEN 문구",
    ]) {
      await userEvent.click(button("고른 항목 적용"));
      await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(message));
      expect(screen.getByRole("alert")).toHaveFocus();
    }
  });
});

describe("README.md로 다시 정리", () => {
  const POST_README = "POST /api/imports/readme";
  const made = (overrides: Partial<ReadmeResult> = {}): ReadmeResult => ({
    status: "succeeded",
    error_code: null,
    message: null,
    draft: {
      name: "MyTool",
      type: "local",
      summary: program.summary,
      description: "새 상세",
      features: ["새 기능"],
      tech_stack: ["Python"],
      install_guide: null,
      usage_guide: "새 사용법",
      tags: program.tags,
    },
    remaining_today: 18,
    ...overrides,
  });
  const failed = (name: string) =>
    made({
      status: "partial",
      error_code: "MODELDOCK_TIMEOUT",
      message: "ModelDock이 제때 답하지 않았습니다. 직접 입력해 주세요.",
      draft: {
        name,
        type: null,
        summary: null,
        description: null,
        features: [],
        tech_stack: [],
        install_guide: null,
        usage_guide: null,
        tags: [],
      },
    });
  const answer = (result: ReadmeResult) => () => Response.json(result);
  /** 시험이 정할 때까지 답하지 않는다. */
  function hold() {
    let answerWith!: (response: Response) => void;
    const response = new Promise<Response>((resolve) => (answerWith = resolve));
    return { wait: () => response, answer: answerWith };
  }
  const choose = () =>
    fireEvent.change(document.querySelector("[data-kind=readme]")!, {
      target: { files: [new File(["# MyTool"], "README.md")] },
    });
  const readmePanel = () =>
    within(screen.getByRole("region", { name: "README.md로 다시 정리" }));
  const noGithub: Partial<Program> = { github_url: null, usage_guide: "지금 사용법" };

  it("GitHub 주소가 없어도 비교하고, 고른 항목만 작업 ID 없이 저장한다", async () => {
    const { calls, router } = await open({
      [GET_PROGRAM]: [answerProgram(noGithub)],
      [POST_README]: [answer(made())],
      [PATCH]: [answerProgram({ ...noGithub, usage_guide: "새 사용법" })],
    });
    expect(readmePanel().getByText(/비공개 프로그램도 파일의 내용을 보냅니다\./)).toBeVisible();
    choose();
    expect(await heading("달라진 항목 3개")).toHaveFocus();
    expect(bodies(calls, "POST", "/api/imports/readme")).toEqual([{ readme: "# MyTool" }]);
    // 다루지 않는 버전과 GitHub 주소는 바꾸지도, 확인하지 못했다고 하지도 않는다.
    expect(rowNames()).toEqual(["상세 소개 바꾸기", "주요 기능 바꾸기", "사용법 바꾸기"]);
    expect(
      screen.getByText("README에서 확인하지 못해 그대로 두는 항목: 설치와 실행 방법"),
    ).toBeInTheDocument();
    for (const box of screen.getAllByRole("checkbox")) expect(box).not.toBeChecked();
    expect(patches(calls)).toEqual([]);
    expect(router.state.location.search).toBe("");

    await userEvent.click(row("사용법"));
    await userEvent.click(button("고른 항목 적용"));
    await screen.findByText("고른 항목 1개를 적용했습니다.");
    expect(patches(calls)).toEqual([
      { usage_guide: "새 사용법", expected_updated_at: saved.updated_at },
    ]);
  });

  it("그사이 바뀌었으면 비교를 새로 만들고 저절로 다시 보내지 않는다", async () => {
    const latest = { description: "남이 고친 상세", updated_at: "2026-12-26T10:00:00.000Z" };
    const { calls } = await open({
      [GET_PROGRAM]: [answerProgram(), answerProgram(), answerProgram(latest)],
      [POST_README]: [answer(made())],
      [PATCH]: [() => errorResponse(409, "EDIT_CONFLICT"), answerProgram()],
    });
    choose();
    await heading("달라진 항목 3개");
    await userEvent.click(row("상세 소개"));
    await userEvent.click(row("사용법"));
    await userEvent.click(button("고른 항목 적용"));
    expect(await screen.findByText(/^그 사이에 다른 곳에서 내용이 바뀌었습니다\./)).toHaveFocus();
    expect(row("상세 소개")).not.toBeChecked();
    expect(row("사용법")).toBeChecked();
    expect(patches(calls)).toHaveLength(1);
    await userEvent.click(button("고른 항목 적용"));
    await screen.findByText("고른 항목 1개를 적용했습니다.");
    expect(patches(calls)[1]).toEqual({
      usage_guide: "새 사용법",
      expected_updated_at: latest.updated_at,
    });
  });

  it.each(["MyTool", ""])(
    "ModelDock이 실패하고 바뀐 것이 없으면(이름 '%s') 서버의 문구만 보여 주고 다시 시도할 수 있다",
    async (name) => {
      const { calls } = await open({
        [GET_PROGRAM]: [answerProgram(noGithub)],
        [POST_README]: [answer(failed(name)), answer(made())],
      });
      choose();
      await waitFor(() =>
        expect(readmePanel().getByRole("status")).toHaveTextContent(failed(name).message!),
      );
      expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
      expect(screen.queryByText(/^달라진 항목/)).not.toBeInTheDocument();
      expect(screen.queryByText(/그대로 두는 항목/)).not.toBeInTheDocument();
      await userEvent.click(readmePanel().getByRole("button", { name: "다시 시도" }));
      await heading("달라진 항목 3개");
      expect(bodies(calls, "POST", "/api/imports/readme")).toHaveLength(2);
    },
  );

  it("ModelDock이 실패해도 제목이 다르면 이름만 고를 수 있다", async () => {
    await open({ [POST_README]: [answer(failed("새 이름"))] });
    choose();
    await heading("달라진 항목 1개");
    expect(rowNames()).toEqual(["이름 바꾸기"]);
    expect(screen.queryByText(/그대로 두는 항목/)).not.toBeInTheDocument();
  });

  it("기다리는 동안 GitHub 정리와 적용을 막고, 실패하면 앞의 비교와 선택을 남긴다", async () => {
    const held = hold();
    const { calls } = await compare({ [POST_README]: [held.wait] });
    await userEvent.click(row("이름"));
    choose();
    await screen.findByText(/^몇 분 걸릴 수 있습니다\./);
    expect(row("이름")).toBeDisabled();
    expect(button("고른 항목 적용")).toHaveAttribute("aria-disabled", "true");
    await act(async () => held.answer(Response.json(failed("새 이름"))));
    await waitFor(() => expect(row("이름")).toBeEnabled());
    expect(row("이름")).toBeChecked();
    expect(screen.getByRole("heading", { level: 2, name: "달라진 항목 3개" })).toBeVisible();
    expect(patches(calls)).toEqual([]);
  });

  it("README를 정리하는 동안 GitHub 정리를 시작하지 않는다", async () => {
    const { calls } = await open({ [POST_README]: [hold().wait] });
    choose();
    await screen.findByText(/^몇 분 걸릴 수 있습니다\./);
    expect(button("정리 시작")).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(button("정리 시작"));
    expect(bodies(calls, "POST", "/api/imports")).toEqual([]);
  });

  it("GitHub를 정리하는 동안 README를 보내지 않는다", async () => {
    const { calls } = await open(
      { [GET_JOB]: [answerJob({ status: "summarizing", draft: null })] },
      `?job=${ID}`,
    );
    await waitFor(() => expect(live()).toHaveTextContent("정리하는 중"));
    expect(button("README.md 고르기")).toHaveAttribute("aria-disabled", "true");
    choose();
    await act(async () => {});
    expect(bodies(calls, "POST", "/api/imports/readme")).toEqual([]);
  });

  it("나중에 끝난 쪽만 비교하고, 그쪽의 방법으로 저장한다", async () => {
    const { calls, router } = await compare({
      [POST_README]: [answer(made())],
      [PATCH]: [answerProgram()],
    });
    choose();
    await waitFor(() => expect(queryRow("사용법")).toBeInTheDocument());
    expect(rowNames()).toEqual(["상세 소개 바꾸기", "주요 기능 바꾸기", "사용법 바꾸기"]);
    expect(router.state.location.search).toBe("");
    expect(screen.queryByText(/^저장소를 다시 읽었습니다/)).not.toBeInTheDocument();

    await userEvent.click(button("정리 시작"));
    await waitFor(() => expect(queryRow("이름")).toBeInTheDocument());
    expect(queryRow("사용법")).not.toBeInTheDocument();
    expect(screen.queryByText(/^README\.md를 읽었습니다/)).not.toBeInTheDocument();
    await userEvent.click(row("이름"));
    await userEvent.click(button("고른 항목 적용"));
    await screen.findByText("고른 항목 1개를 적용했습니다.");
    expect(patches(calls)[0]).toHaveProperty("import_job_id", ID);
  });

  it("서버가 거절하면 까닭을 보여 주고 비교를 만들지 않는다", async () => {
    await open({ [POST_README]: [() => errorResponse(409, "IMPORT_IN_PROGRESS")] });
    choose();
    await waitFor(() =>
      expect(readmePanel().getByRole("status")).toHaveTextContent("IMPORT_IN_PROGRESS 문구"),
    );
    expect(readmePanel().queryByText(/등록할 수도 있습니다/)).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });
});
