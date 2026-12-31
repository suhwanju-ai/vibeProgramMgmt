import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";

import {
  errorResponse,
  member,
  preloadPages,
  program,
  renderApp,
  stubApi,
} from "../../test-utils";
import type { ImportJob } from "./import-job";
import type { ReadmeResult } from "./readme-draft";

beforeAll(() => preloadPages());

const POST = "POST /api/imports/readme";
const ID = "0193f5a0-4444-7000-8000-000000000001";
const GET = `GET /api/imports/${ID}`;
const URL_A = "https://github.com/example/mytool";

const result = (overrides: Partial<ReadmeResult> = {}): ReadmeResult => ({
  status: "succeeded",
  error_code: null,
  message: null,
  draft: {
    name: "mytool",
    type: "local",
    summary: "사진 정리 도구",
    description: "## 소개",
    features: ["날짜별 폴더"],
    tech_stack: ["Python"],
    install_guide: null,
    usage_guide: "1. 폴더를 고릅니다.",
    tags: ["사진"],
  },
  remaining_today: 18,
  ...overrides,
});
const partial = result({
  status: "partial",
  error_code: "MODELDOCK_TIMEOUT",
  message: "ModelDock이 제때 답하지 않았습니다. 직접 입력해 주세요.",
  draft: {
    name: "readme-name",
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
const job = (overrides: Partial<ImportJob> = {}): ImportJob => ({
  id: ID,
  status: "succeeded",
  github_url: URL_A,
  program_id: null,
  is_private: false,
  error_code: null,
  message: null,
  retry_at: null,
  draft: { ...result().draft, version: "1.2.0", website_url: null },
  created_at: "2026-12-26T01:00:00.000Z",
  finished_at: null,
  ...overrides,
});

const user = userEvent.setup();
const field = (name: string) => screen.getByRole("textbox", { name });
const button = (name: string) => screen.getByRole("button", { name });
const panel = () => within(screen.getByRole("region", { name: "README.md로 초안 만들기" }));
const live = () => panel().getByRole("status");
const readme = (text: BlobPart = "# mytool", name = "README.md") =>
  new File([text], name, { type: "text/markdown" });
const choose = (file: File) =>
  fireEvent.change(document.querySelector("[data-kind=readme]")!, { target: { files: [file] } });

/** 시험이 정할 때까지 답하지 않는다. */
function hold() {
  let answer!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => {
    answer = resolve;
  });
  return { wait: () => response, answer };
}

async function open(answers: Parameters<typeof stubApi>[0] = {}, search = "") {
  const stub = stubApi({
    "GET /api/me": [() => Response.json(member)],
    [POST]: [() => Response.json(result())],
    ...answers,
  });
  const app = renderApp(`/programs/new${search}`);
  await screen.findByRole("heading", { level: 1, name: "프로그램 등록" });
  return { ...stub, ...app };
}
const sentTo = (calls: ReturnType<typeof stubApi>["calls"], path: string) =>
  calls.filter(([sent, init]) => sent === path && init?.method === "POST");
const bodies = (calls: ReturnType<typeof stubApi>["calls"], path = "/api/imports/readme") =>
  sentTo(calls, path).map(([, init]) => JSON.parse(String(init?.body)) as unknown);

describe("README.md로 초안 만들기", () => {
  it("글로 읽어 보내고, 기다리는 동안 입력한 것은 두고 빈 항목만 채운다", async () => {
    const held = hold();
    const { calls } = await open({ [POST]: [held.wait] });
    const click = vi.spyOn(HTMLInputElement.prototype, "click");
    await user.click(button("README.md 고르기"));
    expect(click).toHaveBeenCalledOnce();

    choose(readme("# 제목\n글"));
    await waitFor(() => expect(live()).toHaveTextContent("README.md를 정리하는 중"));
    await waitFor(() => expect(bodies(calls)).toEqual([{ readme: "# 제목\n글" }]));
    expect(screen.getByText(/^README 정리: 정리하는 중/)).toBeInTheDocument();
    await user.type(field("한 줄 소개 필수"), "내 소개");
    await user.click(field("버전"));
    await act(async () => held.answer(Response.json(result())));

    await waitFor(() => expect(live()).toHaveTextContent(/^README\.md로 빈 항목을 채웠습니다\./));
    expect(field("이름 필수")).toHaveValue("mytool");
    expect(field("이름 필수")).toHaveAccessibleDescription("자동 작성");
    expect(field("한 줄 소개 필수")).toHaveValue("내 소개");
    expect(field("GitHub 주소")).toHaveValue("");
    // 다른 곳을 입력하던 초점은 옮기지 않는다.
    expect(field("버전")).toHaveFocus();
    expect(
      screen.getByText("README에서 확인하지 못해 비워 둔 항목: 설치와 실행 방법, 버전"),
    ).toBeInTheDocument();
    expect(sentTo(calls, "/api/programs")).toEqual([]);
  });

  it("상세 소개, 주요 기능, 사용법을 채우고 그대로 등록한다", async () => {
    const made = {
      ...result().draft,
      description: "## 소개\n사진을 정리합니다.",
      features: ["날짜별 폴더", "중복 찾기"],
      usage_guide: "1. 폴더를 고릅니다.\n2. **정리**를 누릅니다.",
      install_guide: "압축을 풉니다.",
    };
    const { calls } = await open({
      [POST]: [() => Response.json(result({ draft: made }))],
      "POST /api/programs": [() => Response.json(program, { status: 201 })],
      [`GET /api/programs/${program.id}`]: [() => Response.json(program)],
    });
    choose(readme());
    expect(
      await screen.findByText(
        "채운 항목: 종류, 이름, 한 줄 소개, 설치와 실행 방법, 상세 소개, 주요 기능, 사용법, 태그, 기술 스택",
      ),
    ).toBeInTheDocument();
    expect(field("상세 소개")).toHaveValue(made.description);
    expect(field("주요 기능")).toHaveValue("날짜별 폴더\n중복 찾기");
    expect(field("사용법")).toHaveValue(made.usage_guide);
    for (const name of ["상세 소개", "주요 기능", "사용법"]) {
      expect(field(name)).toHaveAccessibleDescription(/^자동 작성/);
    }
    await user.selectOptions(screen.getByRole("combobox", { name: "상태 필수" }), "운영 중");
    await user.click(button("프로그램 등록"));
    await waitFor(() => expect(bodies(calls, "/api/programs")).toHaveLength(1));
    expect(bodies(calls, "/api/programs")[0]).toMatchObject({
      description: made.description,
      features: made.features,
      usage_guide: made.usage_guide,
      install_guide: made.install_guide,
    });
  });

  it.each(["website", "app"] as const)(
    "%s이어도 사용법을 채우고, 설치와 실행 방법은 보내지 않는다",
    async (type) => {
      const made = { ...result().draft, type, install_guide: "설치 글" };
      const { calls } = await open({
        [POST]: [() => Response.json(result({ draft: made }))],
        "POST /api/programs": [() => Response.json(program, { status: 201 })],
        [`GET /api/programs/${program.id}`]: [() => Response.json(program)],
      });
      choose(readme());
      await waitFor(() => expect(field("사용법")).toHaveValue("1. 폴더를 고릅니다."));
      expect(screen.queryByRole("textbox", { name: "설치와 실행 방법" })).not.toBeInTheDocument();
      if (type === "website") {
        await user.type(field("접속 주소 필수"), "https://example.com");
      }
      await user.selectOptions(screen.getByRole("combobox", { name: "상태 필수" }), "운영 중");
      await user.click(button("프로그램 등록"));
      await waitFor(() => expect(bodies(calls, "/api/programs")).toHaveLength(1));
      const [sent] = bodies(calls, "/api/programs");
      expect(sent).toMatchObject({ type, usage_guide: "1. 폴더를 고릅니다." });
      expect(sent).not.toHaveProperty("install_guide");
    },
  );

  it("등록할 때 작업 ID와 GitHub 주소를 보내지 않는다", async () => {
    const { calls } = await open({
      "POST /api/programs": [() => Response.json(program, { status: 201 })],
      [`GET /api/programs/${program.id}`]: [() => Response.json(program)],
    });
    choose(readme());
    await screen.findByText(/^채운 항목/);
    await user.selectOptions(screen.getByRole("combobox", { name: "상태 필수" }), "운영 중");
    await user.click(button("프로그램 등록"));
    await screen.findByRole("heading", { level: 1, name: program.name });

    const [sent] = bodies(calls, "/api/programs");
    expect(sent).toMatchObject({ name: "mytool", github_url: null });
    expect(sent).not.toHaveProperty("import_job_id");
  });

  it.each([
    [".md나 .markdown 파일을 골라 주세요.", readme("글", "README.txt")],
    ["README 내용이 비어 있습니다.", readme(" \n")],
    // CP949의 '가나', BOM이 있는 UTF-16, BOM이 없는 UTF-16
    ["글자가 깨져 읽을 수 없습니다.", readme(new Uint8Array([0xb0, 0xa1, 0xb3, 0xaa]))],
    ["글자가 깨져 읽을 수 없습니다.", readme(new Uint8Array([0xff, 0xfe, 0x23, 0x00]))],
    ["글자가 깨져 읽을 수 없습니다.", readme(new Uint8Array([0x23, 0x00, 0x41, 0x00]))],
  ])("보내기 전에 막는다: %s", async (message, file) => {
    const { calls } = await open();
    choose(file);
    await waitFor(() => expect(live()).toHaveTextContent(message));
    expect(calls.filter(([path]) => path.startsWith("/api/imports"))).toEqual([]);
    expect(button("README.md 고르기")).toHaveAttribute("aria-disabled", "false");
  });

  // 800,000바이트를 넘는 파일은 잘라 읽는다. 한글은 3바이트라 마지막 글자가 반만 남는다.
  it.each([
    ["a".repeat(900_000), "a".repeat(200_000)],
    ["가".repeat(300_000), "가".repeat(200_000)],
  ])("큰 파일은 앞의 200,000자만 보낸다 %#", async (content, expected) => {
    const { calls } = await open();
    choose(readme(content, "README.MARKDOWN"));
    await waitFor(() => expect(bodies(calls)).toHaveLength(1));
    const [{ readme: sent }] = bodies(calls) as [{ readme: string }];
    expect(sent.length).toBe(expected.length);
    expect(sent === expected).toBe(true);
  });

  it("UTF-8의 BOM은 빼고 보낸다", async () => {
    const { calls } = await open();
    choose(readme("\uFEFF# 제목"));
    await waitFor(() => expect(bodies(calls)).toEqual([{ readme: "# 제목" }]));
  });

  it("기다리지 않기를 누르면 요청을 취소하고, 늦게 온 답을 쓰지 않는다", async () => {
    const held = hold();
    const { calls } = await open({ [POST]: [held.wait] });
    choose(readme());
    await waitFor(() => expect(bodies(calls)).toHaveLength(1));
    await user.click(button("README 결과를 기다리지 않기"));

    expect(sentTo(calls, "/api/imports/readme")[0]![1]?.signal?.aborted).toBe(true);
    expect(live()).toHaveTextContent(/^결과를 양식에 채우지 않습니다\./);
    expect(button("README.md 고르기")).toHaveFocus();
    await act(async () => held.answer(Response.json(result())));
    expect(field("이름 필수")).toHaveValue("");
    expect(button("자동 정리")).toHaveAttribute("aria-disabled", "false");
  });

  it("화면을 떠나면 요청을 취소한다", async () => {
    const { calls, router } = await open({ [POST]: [hold().wait] });
    choose(readme());
    await waitFor(() => expect(bodies(calls)).toHaveLength(1));
    await act(() => router.navigate("/my/programs"));
    expect(sentTo(calls, "/api/imports/readme")[0]![1]?.signal?.aborted).toBe(true);
  });

  it("몇 분이 지나도 화면이 요청을 끊지 않는다", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const held = hold();
      const { calls } = await open({ [POST]: [held.wait] });
      choose(readme());
      await waitFor(() => expect(bodies(calls)).toHaveLength(1));
      await act(() => vi.advanceTimersByTimeAsync(20 * 60_000));
      expect(sentTo(calls, "/api/imports/readme")[0]![1]?.signal?.aborted).toBe(false);
      await act(async () => held.answer(Response.json(result())));
      await waitFor(() => expect(field("이름 필수")).toHaveValue("mytool"));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("GitHub 자동 정리와 함께", () => {
  it("README를 정리하는 동안 GitHub 정리를 시작하지 않는다", async () => {
    const { calls } = await open({ [POST]: [hold().wait] });
    choose(readme());
    await waitFor(() => expect(bodies(calls)).toHaveLength(1));

    expect(button("자동 정리")).toHaveAttribute("aria-disabled", "true");
    expect(button("자동 정리")).toHaveAccessibleDescription(/README\.md를 정리하고 있습니다\./);
    await user.type(field("GitHub 주소"), `${URL_A}{Enter}`);
    await user.click(button("자동 정리"));
    choose(readme());
    expect(sentTo(calls, "/api/imports")).toEqual([]);
    expect(bodies(calls)).toHaveLength(1);
  });

  it("GitHub를 정리하는 동안 README를 보내지 않는다", async () => {
    const { calls } = await open(
      { [GET]: [() => Response.json(job({ status: "summarizing", draft: null }))] },
      `?import=${ID}`,
    );
    await screen.findByText("2 정리하기 (진행 중)");
    expect(button("README.md 고르기")).toHaveAttribute("aria-disabled", "true");
    expect(button("README.md 고르기")).toHaveAccessibleDescription(
      /GitHub 자동 정리가 끝난 뒤에 고를 수 있습니다\./,
    );
    choose(readme());
    await act(async () => {});
    expect(bodies(calls)).toEqual([]);
  });

  it("동의를 기다리던 GitHub 작업은 끝난 뒤에 취소된 것으로 보인다", async () => {
    await open(
      {
        [GET]: [
          () => Response.json(job({ status: "awaiting_consent", is_private: true, draft: null })),
          () => Response.json(job({ status: "cancelled", draft: null })),
        ],
      },
      `?import=${ID}`,
    );
    await screen.findByRole("button", { name: "동의하고 정리하기" });
    choose(readme());
    expect(await screen.findAllByText(/^자동 정리가 취소되었습니다\./)).not.toHaveLength(0);
    expect(field("이름 필수")).toHaveValue("mytool");
  });

  it("일부만 만들었으면 GitHub에서 채운 항목을 지우지 않고, 같은 파일로 다시 할 수 있다", async () => {
    const { calls } = await open(
      { [GET]: [() => Response.json(job())], [POST]: [() => Response.json(partial)] },
      `?import=${ID}`,
    );
    await waitFor(() => expect(field("한 줄 소개 필수")).toHaveValue("사진 정리 도구"));
    choose(readme());

    await waitFor(() => expect(live()).toHaveTextContent(partial.message!));
    expect(field("이름 필수")).toHaveValue("readme-name");
    expect(field("한 줄 소개 필수")).toHaveValue("사진 정리 도구");
    expect(field("한 줄 소개 필수")).toHaveAccessibleDescription(/^자동 작성/);
    expect(field("버전")).toHaveValue("1.2.0");
    expect(field("GitHub 주소")).toHaveValue(URL_A);

    await user.click(panel().getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(bodies(calls)).toHaveLength(2));
  });

  it("README로 만들지 않는 버전은 성공해도 지우지 않는다", async () => {
    await open({ [GET]: [() => Response.json(job())] }, `?import=${ID}`);
    await waitFor(() => expect(field("버전")).toHaveValue("1.2.0"));
    choose(readme());
    await waitFor(() => expect(live()).toHaveTextContent(/^README\.md로 빈 항목을/));
    expect(field("버전")).toHaveValue("1.2.0");
  });

  it("README에 제목이 없으면 GitHub에서 채운 이름을 지우지 않는다", async () => {
    const untitled = result({ draft: { ...result().draft, name: "", summary: "새 소개" } });
    await open(
      { [GET]: [() => Response.json(job())], [POST]: [() => Response.json(untitled)] },
      `?import=${ID}`,
    );
    await waitFor(() => expect(field("이름 필수")).toHaveValue("mytool"));
    choose(readme("글"));
    await waitFor(() => expect(field("한 줄 소개 필수")).toHaveValue("새 소개"));
    expect(field("이름 필수")).toHaveValue("mytool");
    expect(field("이름 필수")).toHaveAccessibleDescription("자동 작성");
  });

  it("멈춘 README 정리가 서버에 남아 있으면 GitHub 쪽에 서버의 까닭을 보여 준다", async () => {
    // README 작업은 이어서 볼 화면이 없어 서버가 작업 ID를 알리지 않는다.
    await open({ "POST /api/imports": [() => errorResponse(409, "IMPORT_IN_PROGRESS")] });
    await user.type(field("GitHub 주소"), `${URL_A}{Enter}`);
    expect(await screen.findAllByText("IMPORT_IN_PROGRESS 문구")).not.toHaveLength(0);
    expect(button("자동 정리")).toHaveAttribute("aria-disabled", "false");
  });
});

describe("실패", () => {
  it("서버의 까닭을 보여 준다", async () => {
    await open({
      [POST]: [
        () => errorResponse(422, "VALIDATION_ERROR", { readme: "README 오류" }),
        () => errorResponse(409, "IMPORT_IN_PROGRESS"),
        () => errorResponse(429, "IMPORT_DAILY_LIMIT"),
        () => Promise.reject(new TypeError("Failed to fetch")),
      ],
    });
    for (const message of [
      "README 오류",
      "IMPORT_IN_PROGRESS 문구",
      "IMPORT_DAILY_LIMIT 문구",
      "서버에 연결하지 못했습니다.",
    ]) {
      choose(readme());
      await waitFor(() => expect(live()).toHaveTextContent(message));
    }
    expect(screen.getByText(/오늘 횟수에 들었을 수 있습니다\.$/)).toBeInTheDocument();
    expect(field("이름 필수")).toHaveValue("");
  });

  it("서버가 붐비면 잠시 뒤 다시 하라고 알리고, 다시 고를 수 있다", async () => {
    const message = "요청이 많습니다. 잠시 뒤 다시 시도해 주세요.";
    const busy = { code: "RATE_LIMITED", message, fields: {}, request_id: "req-1" };
    const { calls } = await open({
      [POST]: [
        () => Response.json({ error: busy }, { status: 429, headers: { "Retry-After": "30" } }),
        () => Response.json(result()),
      ],
    });
    choose(readme());
    await waitFor(() => expect(live()).toHaveTextContent(message));
    // 보이는 안내에는 다시 할 수 있는 시각이 붙는다.
    expect(panel().getByText(/^요청이 많습니다\..+ 이후 다시 시도할 수 있습니다\.$/)).toBeVisible();
    choose(readme());
    await waitFor(() => expect(field("이름 필수")).toHaveValue("mytool"));
    expect(bodies(calls)).toHaveLength(2);
  });

  it("로그인이 끝났으면 입력을 남기고 로그인 화면으로 옮긴다", async () => {
    const { router } = await open({ [POST]: [() => errorResponse(401, "UNAUTHENTICATED")] });
    await user.type(field("이름 필수"), "내 이름");
    choose(readme());
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
  });

  it("관리자가 한도를 0으로 두면 고를 수 없다", async () => {
    await open({
      "GET /api/me": [
        () => Response.json({ ...member, imports: { remaining_today: 0, daily_limit: 0 } }),
      ],
    });
    expect(screen.queryByRole("button", { name: "README.md 고르기" })).not.toBeInTheDocument();
    expect(panel().getByText(/^지금은 README\.md로 초안을 만들 수 없습니다/)).toBeInTheDocument();
  });
});
