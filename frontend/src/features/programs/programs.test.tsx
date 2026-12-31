import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";

import {
  errorResponse,
  member,
  preloadPages,
  program,
  renderApp,
  stubApi,
} from "../../test-utils";
import type { Program, Visibility } from "./program";

beforeAll(() => preloadPages());

const DETAIL = `/programs/${program.id}`;
const EDIT = `${DETAIL}/edit`;
const GET = `GET /api/programs/${program.id}`;
const PATCH = `PATCH /api/programs/${program.id}`;
const DELETE = `DELETE /api/programs/${program.id}`;
const POST = "POST /api/programs";

const signedIn = () => Response.json(member);
const signedOut = () => errorResponse(401, "UNAUTHENTICATED");
const notFound = () => errorResponse(404, "NOT_FOUND");
const offline = () => Promise.reject<Response>(new TypeError("Failed to fetch"));
const found =
  (overrides: Partial<Program> = {}) =>
  () =>
    Response.json({ ...program, ...overrides });
const created = () => Response.json(program, { status: 201 });

const heading = (name: string) => screen.findByRole("heading", { level: 1, name });
const button = (name: string) => screen.getByRole("button", { name });
const field = (name: string | RegExp) => screen.getByRole("textbox", { name });
const sentBody = (calls: ReturnType<typeof stubApi>["calls"], method: string) =>
  calls
    .filter(([, init]) => init?.method === method)
    .map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);

async function openNew(answers: Parameters<typeof stubApi>[0] = {}) {
  const stub = stubApi({ "GET /api/me": [signedIn], [GET]: [found()], ...answers });
  const app = renderApp("/programs/new");
  await heading("프로그램 등록");
  return { ...stub, ...app };
}

async function fillRequired(type: string) {
  await userEvent.click(screen.getByRole("radio", { name: type }));
  await userEvent.type(field("이름 필수"), "MyTool");
  await userEvent.type(field("한 줄 소개 필수"), "소개");
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "상태 필수" }), "운영 중");
}

async function openEdit(answers: Parameters<typeof stubApi>[0] = {}) {
  const stub = stubApi({ "GET /api/me": [signedIn], [GET]: [found()], ...answers });
  const app = renderApp(EDIT);
  await heading("프로그램 수정");
  return { ...stub, ...app };
}

/** 응답을 붙잡아 두었다가 `answer`로 보낸다. */
function heldResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => (resolve = done));
  return { answer: (response: Response) => act(async () => resolve(response)), promise };
}

async function replaceText(name: string, text: string) {
  await userEvent.clear(field(name));
  await userEvent.type(field(name), text);
}

describe("등록", () => {
  it("목록의 버튼으로 연다", async () => {
    stubApi({ "GET /api/me": [signedIn] });
    renderApp("/");

    await userEvent.click((await screen.findAllByRole("link", { name: "프로그램 등록" }))[0]!);

    expect(await heading("프로그램 등록")).toHaveFocus();
  });

  it("방문자는 로그인 화면으로 보낸다", async () => {
    stubApi();
    const { router } = renderApp("/programs/new");

    await heading("로그인");
    expect(router.state.location.search).toBe("?next=%2Fprograms%2Fnew");
  });

  it("웹사이트를 등록하면 기록을 바꿔 상세로 가고 알린다", async () => {
    const { calls, router } = await openNew({ [POST]: [created] });
    expect(screen.getByText("종류를 고르면 필요한 항목이 나타납니다.")).toBeInTheDocument();
    await fillRequired("웹사이트");
    await userEvent.type(field("접속 주소 필수"), "https://example.com");

    await userEvent.click(button("프로그램 등록"));

    expect(await heading("MyTool")).toHaveFocus();
    expect(screen.getByText("프로그램을 등록했습니다.")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(DETAIL);
    expect(router.state.historyAction).toBe("REPLACE");
    expect(sentBody(calls, "POST")).toEqual([
      {
        type: "website",
        name: "MyTool",
        summary: "소개",
        status: "operating",
        visibility: "private",
        website_url: "https://example.com",
        description: "",
        features: [],
        usage_guide: "",
        category_id: null,
        tags: [],
        tech_stack: [],
        version: null,
        github_url: null,
      },
    ]);
  });

  it("로컬 프로그램을 등록한다", async () => {
    const { calls } = await openNew({ [POST]: [created] });
    await fillRequired("로컬 프로그램");
    await userEvent.click(screen.getByRole("checkbox", { name: "macOS" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Windows" }));
    await userEvent.type(field("설치와 실행 방법"), "실행합니다.");

    await userEvent.click(button("프로그램 등록"));

    await heading("MyTool");
    expect(sentBody(calls, "POST")[0]).toMatchObject({
      type: "local",
      supported_os: ["windows", "macos"],
      install_guide: "실행합니다.",
      download_url: null,
    });
  });

  it("앱을 등록한다", async () => {
    const { calls } = await openNew({ [POST]: [created] });
    await fillRequired("앱");
    await userEvent.type(field("App Store 주소"), "https://apps.example.com/1");

    await userEvent.click(button("프로그램 등록"));

    await heading("MyTool");
    expect(sentBody(calls, "POST")[0]).toMatchObject({
      type: "app",
      store_urls: { google_play: null, app_store: "https://apps.example.com/1", other: null },
    });
  });

  it("빈 양식은 보내지 않고 화면 순서의 첫 항목으로 초점을 옮긴다", async () => {
    const { calls } = await openNew();

    await userEvent.click(button("프로그램 등록"));

    expect(await screen.findByText("오류: 종류를 골라 주세요.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("radio", { name: "웹사이트" })).toHaveFocus());
    expect(field("이름 필수")).toHaveAccessibleDescription("오류: 이름을 입력해 주세요.");
    expect(field("이름 필수")).toHaveAttribute("aria-required", "true");
    expect(sentBody(calls, "POST")).toEqual([]);
  });

  it("http와 https가 아닌 주소는 보내지 않는다", async () => {
    const { calls } = await openNew();
    await fillRequired("웹사이트");
    await userEvent.type(field("접속 주소 필수"), "javascript:alert(1)");

    await userEvent.click(button("프로그램 등록"));

    await waitFor(() => expect(field("접속 주소 필수")).toHaveFocus());
    expect(field("접속 주소 필수")).toHaveAccessibleDescription(
      /10분마다 이 주소가 열리는지 점검합니다\..* 오류: http:\/\/ 또는 https:\/\/로 시작하는 주소를 입력해 주세요\.$/,
    );
    expect(sentBody(calls, "POST")).toEqual([]);
  });

  it("서버의 묶음 오류와 GitHub 주소 오류를 입력란에 보여 준다", async () => {
    await openNew({
      [POST]: [
        () => errorResponse(422, "VALIDATION_ERROR", { store_urls: "주소 오류" }),
        () => errorResponse(400, "GITHUB_URL_INVALID", { github_url: "저장소 오류" }),
      ],
    });
    await fillRequired("앱");

    await userEvent.click(button("프로그램 등록"));
    expect(await screen.findByText("오류: 주소 오류")).toBeInTheDocument();
    await waitFor(() => expect(field("Google Play 주소")).toHaveFocus());
    await userEvent.type(field("App Store 주소"), "https://a.example");
    expect(screen.queryByText("오류: 주소 오류")).not.toBeInTheDocument();

    await userEvent.click(button("프로그램 등록"));
    expect(await screen.findByText("오류: 저장소 오류")).toBeInTheDocument();
    await waitFor(() => expect(field("GitHub 주소")).toHaveFocus());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("종류를 바꾸면 저장되지 않는 값을 알리고, 되돌리면 값이 남아 있다", async () => {
    await openNew();
    await fillRequired("로컬 프로그램");
    await userEvent.type(field("설치와 실행 방법"), "실행합니다.");

    await userEvent.click(screen.getByRole("radio", { name: "웹사이트" }));
    expect(
      await screen.findByText("웹사이트에는 설치와 실행 방법이 저장되지 않습니다."),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole("radio", { name: "로컬 프로그램" }));
    expect(field("설치와 실행 방법")).toHaveValue("실행합니다.");
  });

  it("응답을 잃으면 이미 등록됐을 수 있다고 알리고 입력을 남긴다", async () => {
    await openNew({ [POST]: [offline] });
    await fillRequired("로컬 프로그램");

    await userEvent.click(button("프로그램 등록"));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "이미 등록되었을 수 있습니다. 다시 누르기 전에 내 프로그램에서 확인해 주세요.",
    );
    const link = within(alert).getByRole("link", { name: "내 프로그램 열기(새 탭)" });
    expect(link).toHaveAttribute("href", "/my/programs");
    expect(link).toHaveAttribute("target", "_blank");
    expect(alert).toHaveFocus();
    expect(field("이름 필수")).toHaveValue("MyTool");
  });

  it("연달아 제출해도 한 번만 보낸다", async () => {
    const { calls } = await openNew({ [POST]: [created] });
    await fillRequired("로컬 프로그램");

    const form = document.querySelector("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);

    await heading("MyTool");
    expect(sentBody(calls, "POST")).toHaveLength(1);
  });
});

const visibilityCases: [string, Visibility][] = [
  ["비공개", "private"],
  ["회원 공개", "members"],
  ["전체 공개", "public"],
];
const radio = (name: string) => screen.getByRole("radio", { name });

describe("공개 범위", () => {
  it("등록은 비공개로 시작하고 도움말과 관리자 안내를 연결한다", async () => {
    await openNew();

    const group = screen.getByRole("radiogroup", { name: "공개 범위 필수" });
    expect(group).toHaveAccessibleDescription(
      "관리자는 운영을 위해 비공개 프로그램도 볼 수 있습니다.",
    );
    expect(
      within(group)
        .getAllByRole("radio")
        .map((input) => input.getAttribute("aria-label")),
    ).toEqual(["비공개", "회원 공개", "전체 공개"]);
    expect(radio("비공개")).toBeChecked();
    expect(radio("비공개")).toHaveAccessibleDescription(
      "등록한 회원과 관리자만 볼 수 있습니다.",
    );
    expect(radio("회원 공개")).toHaveAccessibleDescription("로그인한 회원이 볼 수 있습니다.");
    expect(radio("전체 공개")).toHaveAccessibleDescription(
      "로그인하지 않은 사람도 볼 수 있습니다. 등록자 이름도 함께 보입니다.",
    );

    // 무엇을 골라도 안내는 남는다.
    await userEvent.click(radio("전체 공개"));
    expect(
      screen.getByText("관리자는 운영을 위해 비공개 프로그램도 볼 수 있습니다."),
    ).toBeInTheDocument();
  });

  it.each(visibilityCases)("%s로 등록한다", async (name, visibility) => {
    const { calls } = await openNew({ [POST]: [created] });
    await fillRequired("로컬 프로그램");
    await userEvent.click(radio(name));

    await userEvent.click(button("프로그램 등록"));

    await heading("MyTool");
    expect(sentBody(calls, "POST")[0]).toMatchObject({ visibility });
  });

  it.each(visibilityCases)("%s로 고치면 공개 범위만 보낸다", async (name, visibility) => {
    const before = visibility === "private" ? "public" : "private";
    const { calls } = await openEdit({
      [GET]: [found({ visibility: before })],
      [PATCH]: [found({ visibility })],
    });
    expect(radio(before === "public" ? "전체 공개" : "비공개")).toBeChecked();
    await userEvent.click(radio(name));

    await userEvent.click(button("저장"));

    await heading("MyTool");
    expect(screen.getByText(name)).toBeInTheDocument();
    expect(sentBody(calls, "PATCH")).toEqual([
      { visibility, expected_updated_at: program.updated_at },
    ]);
  });

  it.each(visibilityCases)("상세에서 회원에게 %s를 보여 준다", async (name, visibility) => {
    stubApi({ "GET /api/me": [signedIn], [GET]: [found({ visibility })] });
    renderApp(DETAIL);
    await heading("MyTool");
    expect(screen.getByText(name)).toBeInTheDocument();
  });

  it("상세에서 방문자에게는 보여 주지 않는다", async () => {
    stubApi({ [GET]: [found({ visibility: "public", can_edit: false, is_owner: false })] });
    renderApp(DETAIL);
    await heading("MyTool");
    expect(screen.getByText("운영 중")).toBeInTheDocument();
    expect(screen.queryByText("전체 공개")).not.toBeInTheDocument();
  });

  it("서버의 오류를 묶음에 보여 주고 첫 라디오로 초점을 옮긴다", async () => {
    await openNew({
      [POST]: [() => errorResponse(422, "VALIDATION_ERROR", { visibility: "공개 범위 오류" })],
    });
    await fillRequired("로컬 프로그램");

    await userEvent.click(button("프로그램 등록"));

    await waitFor(() => expect(radio("비공개")).toHaveFocus());
    expect(
      screen.getByRole("radiogroup", { name: "공개 범위 필수" }),
    ).toHaveAccessibleDescription(
      "관리자는 운영을 위해 비공개 프로그램도 볼 수 있습니다. 오류: 공개 범위 오류",
    );
  });
});

describe("저장됐는지 모르는 수정", () => {
  const LATER = "2026-12-25T11:00:00.000Z";
  const conflicted = () => errorResponse(409, "EDIT_CONFLICT");
  /** 서버는 전체 공개로 저장했지만 응답을 잃었다. */
  const lostSave = {
    [GET]: [found(), found({ visibility: "public", updated_at: LATER })],
    [PATCH]: [offline, conflicted, found({ updated_at: LATER })],
  };

  async function loseResponse() {
    await userEvent.click(radio("전체 공개"));
    await userEvent.click(button("저장"));
    expect(await screen.findByRole("alert")).toHaveTextContent("서버에 연결하지 못했습니다.");
  }

  it.each([
    ["연결 실패", offline],
    ["5xx", () => errorResponse(502, "BAD_GATEWAY")],
  ])("%s 뒤 비공개로 되돌려도 보내고, 유지하면 비공개로 남는다", async (_name, lost) => {
    const { calls } = await openEdit({
      ...lostSave,
      [PATCH]: [lost, ...lostSave[PATCH]!.slice(1)],
    });
    await userEvent.click(radio("전체 공개"));
    await userEvent.click(button("저장"));
    await screen.findByRole("alert");
    await userEvent.click(radio("비공개"));
    await userEvent.click(button("저장"));

    expect(await screen.findByText(/공개 범위: /)).toHaveTextContent(
      "공개 범위: 전체 공개 (내가 고친 항목과 겹침)",
    );
    expect(screen.queryByText("바뀐 내용이 없습니다.")).not.toBeInTheDocument();
    expect(sentBody(calls, "PATCH")[1]).toEqual({
      visibility: "private",
      expected_updated_at: program.updated_at,
    });

    await userEvent.click(button("내 수정을 유지하고 계속"));
    expect(radio("비공개")).toBeChecked();
    await userEvent.click(button("저장"));
    await heading("MyTool");
    expect(sentBody(calls, "PATCH")[2]).toEqual({
      visibility: "private",
      expected_updated_at: LATER,
    });
  });

  it("다른 항목과 함께 되돌려도 공개 범위를 보내고 내 선택을 남긴다", async () => {
    const { calls } = await openEdit(lostSave);
    await loseResponse();
    await userEvent.click(radio("비공개"));
    await replaceText("버전", "2");
    await userEvent.click(button("저장"));

    expect(await screen.findByText(/공개 범위: /)).toHaveTextContent("겹침");
    expect(sentBody(calls, "PATCH")[1]).toMatchObject({ visibility: "private", version: "2" });

    await userEvent.click(button("내 수정을 유지하고 계속"));
    expect(radio("비공개")).toBeChecked();
    await userEvent.click(button("저장"));
    await heading("MyTool");
    expect(sentBody(calls, "PATCH")[2]).toEqual({
      visibility: "private",
      version: "2",
      expected_updated_at: LATER,
    });
  });

  it("서버가 거절한 수정은 되돌리면 보내지 않는다", async () => {
    const { calls } = await openEdit({ [PATCH]: [() => errorResponse(403, "FORBIDDEN")] });
    await userEvent.click(radio("전체 공개"));
    await userEvent.click(button("저장"));
    await screen.findByRole("alert");
    await userEvent.click(radio("비공개"));
    await userEvent.click(button("저장"));
    expect(await screen.findByText("바뀐 내용이 없습니다.")).toBeInTheDocument();
    expect(sentBody(calls, "PATCH")).toHaveLength(1);
  });

  it("비공개로 되돌린 채 나가려 하면 묻는다", async () => {
    await openEdit(lostSave);
    await loseResponse();
    await userEvent.click(radio("비공개"));
    await userEvent.click(screen.getAllByRole("link", { name: "프로그램" })[0]!);
    expect(
      await screen.findByRole("dialog", { name: "저장하지 않고 나갈까요?" }),
    ).toBeInTheDocument();
  });

  /** 로그인이 끝났다가 같은 회원이 돌아온다. */
  function expiringSession() {
    let expired = false;
    const answers = {
      "GET /api/me": [() => (expired ? signedOut() : signedIn())],
      "POST /api/auth/login": [
        () => {
          expired = false;
          return signedIn();
        },
      ],
    };
    async function expireAndReturn({ queryClient }: ReturnType<typeof renderApp>) {
      expired = true;
      await act(() => queryClient.refetchQueries({ queryKey: ["me"] }));
      await heading("로그인");
      await userEvent.type(screen.getByLabelText("이메일"), "user@example.com");
      await userEvent.type(screen.getByLabelText("비밀번호"), "pw{Enter}");
      await heading("프로그램 수정");
    }
    return { answers, expireAndReturn };
  }

  it("로그인이 끝났다가 돌아와도 되돌린 공개 범위를 보낸다", async () => {
    const { answers, expireAndReturn } = expiringSession();
    const app = await openEdit({ ...lostSave, ...answers });
    await loseResponse();
    await userEvent.click(radio("비공개"));

    await expireAndReturn(app);

    expect(radio("비공개")).toBeChecked();
    await userEvent.click(button("저장"));
    await screen.findByText(/공개 범위: /);
    expect(sentBody(app.calls, "PATCH")[1]).toEqual({
      visibility: "private",
      expected_updated_at: program.updated_at,
    });
  });

  it("응답을 기다리다 로그인이 끝나도 보낸 항목을 기억한다", async () => {
    const { answers, expireAndReturn } = expiringSession();
    const { promise } = heldResponse();
    const app = await openEdit({
      ...lostSave,
      [PATCH]: [() => promise, conflicted],
      ...answers,
    });
    await userEvent.click(radio("전체 공개"));
    await userEvent.click(button("저장"));
    await waitFor(() => expect(sentBody(app.calls, "PATCH")).toHaveLength(1));

    await expireAndReturn(app);

    await userEvent.click(radio("비공개"));
    await userEvent.click(button("저장"));
    await screen.findByText(/공개 범위: /);
    expect(sentBody(app.calls, "PATCH")[1]).toMatchObject({ visibility: "private" });
  });
});

describe("저장하는 동안", () => {
  it("공개 범위를 바꿀 수 없고, 실패하면 다시 고를 수 있다", async () => {
    const { answer, promise } = heldResponse();
    await openEdit({ [PATCH]: [() => promise] });
    await userEvent.click(radio("전체 공개"));
    // 라디오에서 Enter로 제출한다.
    await userEvent.keyboard("{Enter}");

    await waitFor(() => expect(radio("비공개")).toBeDisabled());
    expect(button("저장 중…")).toHaveFocus();
    await userEvent.click(radio("비공개"));
    expect(radio("전체 공개")).toBeChecked();

    await answer(errorResponse(403, "FORBIDDEN"));
    expect(await screen.findByRole("alert")).toHaveFocus();
    expect(radio("전체 공개")).toBeChecked();
    await userEvent.click(radio("비공개"));
    expect(radio("비공개")).toBeChecked();
  });
});

describe("태그", () => {
  it("Enter와 쉼표로 넣고 양식은 제출하지 않는다", async () => {
    const { calls } = await openNew();

    await userEvent.type(field("태그"), "사진{Enter}정리,");

    const list = screen.getByRole("list", { name: "넣은 태그" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText("정리을(를) 넣었습니다. 10개 중 2개.")).toBeInTheDocument();
    expect(field("태그")).toHaveValue("");
    expect(sentBody(calls, "POST")).toEqual([]);

    await userEvent.type(field("태그"), "사진{Enter}");
    expect(screen.getByText("이미 넣은 항목입니다.")).toBeInTheDocument();

    await userEvent.click(button("사진 삭제"));
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(field("태그")).toHaveFocus();
  });

  it("한글을 조합하는 중의 Enter는 무시한다", async () => {
    await openNew();
    await userEvent.type(field("태그"), "사진");

    fireEvent.keyDown(field("태그"), { key: "Enter", isComposing: true });

    expect(field("태그")).toHaveValue("사진");
    expect(screen.queryByRole("list", { name: "넣은 태그" })).not.toBeInTheDocument();
  });

  it("10개를 넘으면 넣지 않고 오류를 보여 준다", async () => {
    await openNew();
    fireEvent.change(field("태그"), {
      target: { value: Array.from({ length: 11 }, (_, index) => `t${index}`).join(",") },
    });

    expect(field("태그")).toHaveAccessibleDescription(
      /오류: 태그는 10개까지 넣을 수 있습니다\./,
    );
    expect(screen.queryByRole("list", { name: "넣은 태그" })).not.toBeInTheDocument();
  });
});

describe("나가기", () => {
  it("입력한 내용이 있으면 묻고, 계속 작성하면 남는다", async () => {
    const { router } = await openNew();
    await userEvent.type(field("이름 필수"), "MyTool");

    await userEvent.click(screen.getAllByRole("link", { name: "프로그램" })[0]!);
    const dialog = await screen.findByRole("dialog", { name: "저장하지 않고 나갈까요?" });
    expect(within(dialog).getByRole("button", { name: "계속 작성" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(field("이름 필수")).toHaveValue("MyTool");

    await userEvent.click(screen.getAllByRole("link", { name: "프로그램" })[0]!);
    await userEvent.click(await screen.findByRole("button", { name: "나가기" }));
    await heading("프로그램");
    expect(router.state.location.pathname).toBe("/");
  });

  it("입력한 내용이 없으면 묻지 않는다", async () => {
    await openNew();
    await userEvent.click(button("취소"));
    expect(await heading("내 프로그램")).toBeInTheDocument();
  });
});

describe("로그인이 끝났을 때", () => {
  const login = async () => {
    await heading("로그인");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("이메일"), "user@example.com");
    await userEvent.type(screen.getByLabelText("비밀번호"), "pw{Enter}");
  };
  const RESTORED = "로그인하기 전에 입력하던 내용을 되살렸습니다.";

  it("같은 회원이 돌아오면 입력을 되살린다", async () => {
    const { router, calls } = await openNew({
      "GET /api/me": [signedIn, signedIn, signedOut, signedIn],
      "POST /api/auth/login": [signedIn],
    });
    await fillRequired("로컬 프로그램");
    await userEvent.type(field("태그"), "사진{Enter}쓰는 중");
    await userEvent.click(radio("회원 공개"));

    await userEvent.click(button("프로그램 등록"));
    await screen.findByText("로그인이 끝났습니다. 다시 로그인해 주세요.");
    expect(router.state.location.search).toBe("?next=%2Fprograms%2Fnew");
    await login();

    await heading("프로그램 등록");
    expect(screen.getByText(RESTORED)).toBeInTheDocument();
    expect(field("이름 필수")).toHaveValue("MyTool");
    expect(screen.getByRole("radio", { name: "로컬 프로그램" })).toBeChecked();
    expect(screen.getByRole("combobox", { name: "상태 필수" })).toHaveValue("operating");
    expect(radio("회원 공개")).toBeChecked();
    expect(screen.getByRole("list", { name: "넣은 태그" })).toHaveTextContent("사진");
    expect(field("태그")).toHaveValue("쓰는 중");
    expect(calls.some(([path]) => path === "/api/programs")).toBe(false);
  });

  it("다른 회원에게는 보여 주지 않는다", async () => {
    const other = () => Response.json({ ...member, id: "other" });
    await openNew({
      "GET /api/me": [signedIn, signedIn, signedOut, other],
      "POST /api/auth/login": [other],
    });
    await fillRequired("로컬 프로그램");
    await userEvent.click(button("프로그램 등록"));
    await login();

    await heading("프로그램 등록");
    expect(field("이름 필수")).toHaveValue("");
    expect(screen.queryByText(RESTORED)).not.toBeInTheDocument();
  });

  it("직접 로그아웃하면 버린다", async () => {
    await openNew({
      "POST /api/auth/logout": [() => new Response(null, { status: 204 })],
      "POST /api/auth/login": [signedIn],
    });
    await userEvent.type(field("이름 필수"), "MyTool");
    await userEvent.click(screen.getAllByRole("button", { name: "로그아웃" })[0]!);
    await screen.findByText("로그아웃했습니다.");
    await userEvent.click(within(screen.getByRole("banner")).getByRole("link", { name: "로그인" }));
    await login();

    await userEvent.click((await screen.findAllByRole("link", { name: "프로그램 등록" }))[0]!);
    await heading("프로그램 등록");
    expect(field("이름 필수")).toHaveValue("");
  });

  it("다른 탭에서 끝난 것을 다시 조회하다 알아도 수정하던 내용과 기준 시각을 되살린다", async () => {
    let signedOutElsewhere = false;
    const { queryClient, calls } = await openEdit({
      "GET /api/me": [() => (signedOutElsewhere ? signedOut() : signedIn())],
      "POST /api/auth/login": [
        () => {
          signedOutElsewhere = false;
          return signedIn();
        },
      ],
      [GET]: [found(), found({ updated_at: "2026-12-25T11:00:00.000Z" })],
      [PATCH]: [found()],
    });
    await replaceText("버전", "9.9.9");
    signedOutElsewhere = true;
    await act(() => queryClient.refetchQueries({ queryKey: ["me"] }));
    await login();

    await heading("프로그램 수정");
    expect(field("버전")).toHaveValue("9.9.9");
    await userEvent.click(button("저장"));
    await heading("MyTool");
    expect(sentBody(calls, "PATCH")).toEqual([
      { version: "9.9.9", expected_updated_at: program.updated_at },
    ]);
  });

  it("보던 상세가 404가 되면 로그인이 끝났는지 확인해 로그인 화면으로 보낸다", async () => {
    let expired = false;
    stubApi({
      "GET /api/me": [() => (expired ? signedOut() : signedIn())],
      [GET]: [() => (expired ? notFound() : found()())],
    });
    const { queryClient, router } = renderApp(DETAIL);
    await heading("MyTool");

    expired = true;
    await act(() => queryClient.refetchQueries({ queryKey: ["programs"] }));

    await heading("로그인");
    expect(screen.getByText("로그인이 끝났습니다. 다시 로그인해 주세요.")).toBeInTheDocument();
    expect(router.state.location.search).toBe(`?next=${encodeURIComponent(DETAIL)}`);
  });
});

describe("상세", () => {
  it("늦게 나타난 h1로 초점을 옮기고, 이름을 제목으로 쓴다", async () => {
    let answer!: (response: Response) => void;
    stubApi({
      "GET /api/me": [signedIn],
      [GET]: [() => new Promise<Response>((resolve) => (answer = resolve))],
    });
    const { router } = renderApp("/");
    await heading("프로그램");
    await act(() => router.navigate(DETAIL));
    expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();

    await act(async () => answer(found()()));

    expect(await heading("MyTool")).toHaveFocus();
    expect(document.title).toBe("MyTool | 프로그램 포털");
    expect(screen.getByText("로컬 프로그램")).toBeInTheDocument();
    expect(screen.getByText("운영 중")).toBeInTheDocument();
  });

  it("기다리는 동안 다른 곳으로 옮긴 초점은 그대로 둔다", async () => {
    let answer!: (response: Response) => void;
    stubApi({
      "GET /api/me": [signedIn],
      [GET]: [() => new Promise<Response>((resolve) => (answer = resolve))],
    });
    const { router } = renderApp("/");
    await heading("프로그램");
    await act(() => router.navigate(DETAIL));
    const settings = screen.getAllByRole("link", { name: "내 설정" })[0]!;
    settings.focus();

    await act(async () => answer(found()()));

    await heading("MyTool");
    expect(settings).toHaveFocus();
  });

  it("주소로 처음 열면 초점을 옮기지 않는다", async () => {
    stubApi({ "GET /api/me": [signedIn], [GET]: [found()] });
    renderApp(DETAIL);
    await heading("MyTool");
    expect(document.body).toHaveFocus();
  });

  it("고칠 수 없으면 수정과 삭제가 없다", async () => {
    stubApi({ "GET /api/me": [signedIn], [GET]: [found({ can_edit: false })] });
    renderApp(DETAIL);
    await heading("MyTool");
    expect(screen.queryByRole("link", { name: "수정" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "삭제" })).not.toBeInTheDocument();
  });

  it("볼 수 없으면 404이고 방문자에게만 로그인을 권한다", async () => {
    stubApi({ [GET]: [notFound] });
    renderApp(DETAIL);
    await heading("페이지를 찾을 수 없습니다");
    expect(
      within(screen.getByRole("main")).getByRole("link", { name: "로그인" }),
    ).toHaveAttribute("href", `/login?next=${encodeURIComponent(DETAIL)}`);
  });

  it("회원의 404에는 로그인을 권하지 않는다", async () => {
    stubApi({ "GET /api/me": [signedIn], [GET]: [notFound] });
    renderApp(DETAIL);
    await heading("페이지를 찾을 수 없습니다");
    expect(screen.queryByRole("link", { name: "로그인" })).not.toBeInTheDocument();
  });

  it("실패하면 다시 시도하고 새 h1로 초점을 옮긴다", async () => {
    stubApi({
      "GET /api/me": [signedIn],
      [GET]: [() => errorResponse(400, "SOMETHING"), found()],
    });
    renderApp(DETAIL);
    await heading("화면을 불러오지 못했습니다");
    await userEvent.click(button("다시 시도"));
    expect(await heading("MyTool")).toHaveFocus();
  });
});

describe("삭제", () => {
  async function openDialog(answers: Parameters<typeof stubApi>[0] = {}) {
    const stub = stubApi({ "GET /api/me": [signedIn], [GET]: [found()], ...answers });
    const app = renderApp(DETAIL);
    await heading("MyTool");
    await userEvent.click(button("삭제"));
    const dialog = await screen.findByRole("dialog", { name: "MyTool 프로그램을 삭제할까요?" });
    return { ...stub, ...app, dialog };
  }
  const confirm = () => userEvent.click(button("프로그램 삭제"));

  it("확인하기 전에는 지우지 않고, Esc로 닫으면 삭제 버튼으로 돌아간다", async () => {
    const { dialog, calls } = await openDialog();
    expect(within(dialog).getByRole("button", { name: "취소" })).toHaveFocus();
    expect(dialog).toHaveAccessibleDescription(
      "받은 의견과 답변도 모두 지워집니다. 되돌릴 수 없습니다.",
    );

    await userEvent.keyboard("{Escape}");

    expect(button("삭제")).toHaveFocus();
    expect(calls.every(([, init]) => init?.method === "GET")).toBe(true);
  });

  it("확인하면 지우고 내 프로그램에서 알린다", async () => {
    const { router, queryClient } = await openDialog({
      [DELETE]: [() => new Response(null, { status: 204 })],
    });

    await confirm();

    expect(await heading("내 프로그램")).toHaveFocus();
    expect(router.state.location.pathname).toBe("/my/programs");
    expect(screen.getByText("MyTool 프로그램을 삭제했습니다.")).toBeInTheDocument();
    expect(router.state.historyAction).toBe("REPLACE");
    await waitFor(() =>
      expect(queryClient.getQueryData(["programs", "detail", program.id])).toBeUndefined(),
    );
  });

  it("관리자가 남의 프로그램을 지우면 등록자를 알리고 프로그램 관리로 간다", async () => {
    const { router, dialog } = await openDialog({
      "GET /api/me": [() => Response.json({ ...member, role: "admin" })],
      [GET]: [found({ is_owner: false })],
      [DELETE]: [() => new Response(null, { status: 204 })],
    });
    expect(dialog).toHaveAccessibleDescription(/등록자 홍길동.*등록한 회원에게 알림이 가지 않습니다\./);
    await confirm();
    await heading("프로그램 관리");
    expect(router.state.location.pathname).toBe("/admin/programs");
    expect(router.state.historyAction).toBe("REPLACE");
    expect(screen.getByText("MyTool 프로그램을 삭제했습니다.")).toBeInTheDocument();
  });

  it("이미 없으면 그렇게 알리고 옮긴다", async () => {
    await openDialog({ [DELETE]: [notFound] });
    await confirm();
    await heading("내 프로그램");
    expect(
      screen.getByText("이미 삭제되었거나 볼 수 없는 프로그램입니다."),
    ).toBeInTheDocument();
  });

  it("거절되면 대화 상자에 이유를 보여 준다", async () => {
    const { dialog } = await openDialog({ [DELETE]: [() => errorResponse(403, "FORBIDDEN")] });
    await confirm();
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("FORBIDDEN 문구");
  });

  it("응답을 잃으면 다시 확인해 남아 있을 때만 오류를 보여 준다", async () => {
    const { dialog } = await openDialog({ [DELETE]: [offline] });
    await confirm();
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "서버에 연결하지 못했습니다.",
    );
  });

  it("응답을 잃었지만 지워졌으면 옮긴다", async () => {
    let deleted = false;
    await openDialog({
      [GET]: [() => (deleted ? notFound() : found()())],
      [DELETE]: [
        () => {
          deleted = true;
          return offline();
        },
      ],
    });
    await confirm();
    await heading("내 프로그램");
    expect(
      screen.getByText("이미 삭제되었거나 볼 수 없는 프로그램입니다."),
    ).toBeInTheDocument();
  });
});

describe("수정", () => {
  it("바뀐 항목과 처음 받은 시각만 보내고 상세로 간다", async () => {
    const { calls } = await openEdit({ [PATCH]: [found({ version: "1.3.0" })] });
    expect(field("이름 필수")).toHaveValue("MyTool");
    expect(screen.getByRole("checkbox", { name: "Windows" })).toBeChecked();
    await replaceText("버전", "1.3.0");

    await userEvent.click(button("저장"));

    expect(await heading("MyTool")).toHaveFocus();
    expect(screen.getByText("저장했습니다.")).toBeInTheDocument();
    expect(sentBody(calls, "PATCH")).toEqual([
      { version: "1.3.0", expected_updated_at: program.updated_at },
    ]);
  });

  it("바뀐 것이 없으면 보내지 않는다", async () => {
    const { calls } = await openEdit();
    await userEvent.click(button("저장"));
    expect(await screen.findByText("바뀐 내용이 없습니다.")).toBeInTheDocument();
    expect(sentBody(calls, "PATCH")).toEqual([]);
  });

  it.each([
    ["볼 수만 있으면 403", found({ can_edit: false }), "이 페이지를 볼 권한이 없습니다"],
    ["볼 수 없으면 404", notFound, "페이지를 찾을 수 없습니다"],
  ])("%s 화면이다", async (_name, answer, title) => {
    stubApi({ "GET /api/me": [signedIn], [GET]: [answer] });
    renderApp(EDIT);
    expect(await heading(title)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "저장" })).not.toBeInTheDocument();
  });

  it("저장하다 거절되면 이유를 보여 주고 입력을 남긴다", async () => {
    await openEdit({ [PATCH]: [() => errorResponse(403, "FORBIDDEN"), notFound] });
    await replaceText("버전", "2");

    await userEvent.click(button("저장"));
    expect(await screen.findByRole("alert")).toHaveTextContent("FORBIDDEN 문구");
    await userEvent.click(button("저장"));
    expect(
      await screen.findByText("삭제되었거나 볼 수 없는 프로그램입니다."),
    ).toBeInTheDocument();
    expect(field("버전")).toHaveValue("2");
  });

  it("종류를 바꿔 저장된 값이 지워지면 저장하기 전에 확인한다", async () => {
    const { calls } = await openEdit({ [PATCH]: [found({ type: "website" })] });
    await userEvent.click(screen.getByRole("radio", { name: "웹사이트" }));
    expect(
      await screen.findByText("저장하면 지원 OS, 설치와 실행 방법이 지워집니다."),
    ).toBeInTheDocument();
    await userEvent.type(field("접속 주소 필수"), "https://example.com");

    await userEvent.click(button("저장"));
    const dialog = await screen.findByRole("dialog", { name: "종류를 바꿔 저장할까요?" });
    expect(dialog).toHaveAccessibleDescription(
      "지원 OS, 설치와 실행 방법이 지워지며 되돌릴 수 없습니다.",
    );
    await userEvent.keyboard("{Escape}");
    expect(button("저장")).toHaveFocus();
    expect(sentBody(calls, "PATCH")).toEqual([]);

    await userEvent.click(button("저장"));
    await userEvent.click(await screen.findByRole("button", { name: "바꿔서 저장" }));
    await heading("MyTool");
    expect(sentBody(calls, "PATCH")).toEqual([
      {
        type: "website",
        website_url: "https://example.com",
        expected_updated_at: program.updated_at,
      },
    ]);
  });
});

describe("다른 탭에서 로그인한 사람이 바뀌었을 때", () => {
  const other = { ...member, id: "0193f5a0-1111-7000-8000-000000000002", name: "김영희" };
  const noContent = () => new Response(null, { status: 204 });

  /** `switchMember`를 부르면 쿠키가 다른 회원의 것이 되고 화면이 그것을 알아챈다. */
  function stubTwoMembers(answers: Parameters<typeof stubApi>[0]) {
    let current = member;
    stubApi({
      "GET /api/me": [() => Response.json(current)],
      [GET]: [() => (current === member ? found()() : notFound())],
      ...answers,
    });
    return async ({ queryClient }: ReturnType<typeof renderApp>) => {
      current = other;
      await act(() => queryClient.refetchQueries({ queryKey: ["me"] }));
    };
  }

  it("이전 회원의 삭제 알림을 보여 주지 않는다", async () => {
    const switchMember = stubTwoMembers({ [DELETE]: [noContent] });
    const app = renderApp(DETAIL);
    await heading("MyTool");
    await userEvent.click(button("삭제"));
    await userEvent.click(button("프로그램 삭제"));
    await screen.findByText("MyTool 프로그램을 삭제했습니다.");

    await switchMember(app);

    await screen.findByText("김영희");
    expect(screen.queryByText(/MyTool/)).not.toBeInTheDocument();
  });

  it("늦게 온 저장 응답을 새 회원의 캐시에 넣지 않는다", async () => {
    const { answer, promise } = heldResponse();
    const switchMember = stubTwoMembers({ [PATCH]: [() => promise] });
    const app = renderApp(EDIT);
    await heading("프로그램 수정");
    await replaceText("버전", "2");
    await userEvent.click(button("저장"));
    await switchMember(app);
    await heading("페이지를 찾을 수 없습니다");

    await answer(found({ version: "2" })());

    expect(app.queryClient.getQueryData(["programs", "detail", program.id])).toBeUndefined();
    expect(app.router.state.location.pathname).toBe(EDIT);
    expect(document.body).not.toHaveTextContent("MyTool");
  });

  it("늦게 온 삭제 응답으로 새 회원의 화면을 옮기지 않는다", async () => {
    const { answer, promise } = heldResponse();
    const switchMember = stubTwoMembers({ [DELETE]: [() => promise] });
    const app = renderApp(DETAIL);
    await heading("MyTool");
    await userEvent.click(button("삭제"));
    await userEvent.click(button("프로그램 삭제"));
    await switchMember(app);
    await heading("페이지를 찾을 수 없습니다");

    await answer(noContent());

    expect(app.router.state.location.pathname).toBe(DETAIL);
    expect(document.body).not.toHaveTextContent("MyTool");
  });
});

describe("분류", () => {
  const utility = { id: "0193f5a0-3333-7000-8000-000000000001", name: "유틸리티", sort_order: 10 };
  const work = { id: "0193f5a0-3333-7000-8000-000000000002", name: "업무", sort_order: 20 };
  const CATEGORIES = "GET /api/categories";
  const listed =
    (...items: object[]) =>
    () =>
      Response.json({ items });
  const saved = { category: { id: utility.id, name: utility.name } };
  const select = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "분류" });
  const shown = () => select().selectedOptions[0]!.textContent;

  it("등록은 분류 없음으로 시작하고 고른 분류를 보낸다", async () => {
    const { calls } = await openNew({ [CATEGORIES]: [listed(utility, work)], [POST]: [created] });
    await screen.findByRole("option", { name: "업무" });
    expect(shown()).toBe("분류 없음");
    expect([...select().options].map(({ text }) => text)).toEqual([
      "분류 없음",
      "유틸리티",
      "업무",
    ]);
    await fillRequired("앱");
    await userEvent.selectOptions(select(), "업무");

    await userEvent.click(button("프로그램 등록"));

    await heading("MyTool");
    expect(sentBody(calls, "POST")[0]).toMatchObject({ category_id: work.id });
  });

  it("수정은 목록이 늦게 와도 저장된 분류를 고르고, 비우면 null을 보낸다", async () => {
    const { answer, promise } = heldResponse();
    const { calls } = await openEdit({
      [GET]: [found(saved)],
      [CATEGORIES]: [() => promise],
      [PATCH]: [found()],
    });
    expect(select()).toHaveValue(utility.id);
    await answer(listed(utility, work)());
    await waitFor(() => expect(shown()).toBe("유틸리티"));

    await userEvent.selectOptions(select(), "분류 없음");
    await userEvent.click(button("저장"));

    await heading("MyTool");
    expect(sentBody(calls, "PATCH")).toEqual([
      { category_id: null, expected_updated_at: program.updated_at },
    ]);
  });

  it("고른 분류가 지워졌으면 오류를 보여 주고 목록을 다시 부른다", async () => {
    const { calls } = await openEdit({
      [CATEGORIES]: [listed(utility, work), listed(utility)],
      [PATCH]: [
        () =>
          errorResponse(422, "VALIDATION_ERROR", {
            category_id: "없는 분류입니다. 다시 골라 주세요.",
          }),
        found(saved),
      ],
    });
    await screen.findByRole("option", { name: "업무" });
    await userEvent.selectOptions(select(), "업무");
    await userEvent.click(button("저장"));

    expect(await screen.findByText("오류: 없는 분류입니다. 다시 골라 주세요.")).toBeInTheDocument();
    expect(select()).toHaveFocus();
    await waitFor(() => expect(shown()).toBe("알 수 없음"));
    expect(screen.queryByRole("option", { name: "업무" })).not.toBeInTheDocument();

    await userEvent.selectOptions(select(), "유틸리티");
    await userEvent.click(button("저장"));
    await heading("MyTool");
    expect(sentBody(calls, "PATCH")[1]).toMatchObject({ category_id: utility.id });
  });

  it("저장된 분류가 양식을 연 사이에 지워져도 다른 항목을 저장할 수 있다", async () => {
    const { calls, queryClient } = await openEdit({
      [GET]: [found(saved)],
      [CATEGORIES]: [listed(utility, work), listed(work)],
      [PATCH]: [found()],
    });
    await waitFor(() => expect(shown()).toBe("유틸리티"));
    await act(() => queryClient.invalidateQueries({ queryKey: ["categories"] }));
    await waitFor(() => expect(shown()).toBe("알 수 없음"));

    await replaceText("버전", "1.3.0");
    await userEvent.click(button("저장"));
    await heading("MyTool");
    // 지워진 ID를 보내면 422로 저장이 막힌다.
    expect(sentBody(calls, "PATCH")).toEqual([
      { version: "1.3.0", expected_updated_at: program.updated_at },
    ]);
  });

  it("분류가 지워지고 다른 곳에서 수정도 됐으면 충돌에 분류를 알리고 지워진 ID를 보내지 않는다", async () => {
    const LATER = "2026-12-25T11:00:00.000Z";
    const { calls } = await openEdit({
      [GET]: [found(saved), found({ version: "2.0", updated_at: LATER })],
      [CATEGORIES]: [listed(utility)],
      [PATCH]: [() => errorResponse(409, "EDIT_CONFLICT"), found()],
    });
    await replaceText("한 줄 소개 필수", "내 소개");
    await userEvent.click(button("저장"));
    const alert = await screen.findByRole("alert");
    expect(within(alert).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "분류: 분류 없음",
      "버전: 2.0",
    ]);

    await userEvent.click(button("내 수정을 유지하고 계속"));
    expect(shown()).toBe("분류 없음");
    await userEvent.click(button("저장"));
    await heading("MyTool");
    expect(sentBody(calls, "PATCH")[1]).toEqual({
      summary: "내 소개",
      expected_updated_at: LATER,
    });
  });

  it("목록을 받지 못해도 다른 항목은 저장하고 분류는 건드리지 않는다", async () => {
    const { calls } = await openEdit({
      [GET]: [found(saved)],
      [CATEGORIES]: [() => errorResponse(400, "BAD_REQUEST")],
      [PATCH]: [found(saved)],
    });
    expect(await screen.findByText("분류를 불러오지 못했습니다.")).toBeInTheDocument();
    await replaceText("버전", "1.3.0");
    await userEvent.click(button("저장"));
    await heading("MyTool");
    expect(sentBody(calls, "PATCH")).toEqual([
      { version: "1.3.0", expected_updated_at: program.updated_at },
    ]);
  });
});

describe("동시 수정 충돌", () => {
  const LATER = "2026-12-25T11:00:00.000Z";
  const latest = { version: "1.3.0", summary: "남이 고친 소개", updated_at: LATER };
  const conflicted = () => errorResponse(409, "EDIT_CONFLICT");
  const TITLE = "그 사이에 다른 곳에서 내용이 바뀌었습니다";

  async function openConflict(answers: Parameters<typeof stubApi>[0] = {}) {
    const app = await openEdit({
      [GET]: [found(), found(latest)],
      [PATCH]: [conflicted, found(latest)],
      ...answers,
    });
    await replaceText("한 줄 소개 필수", "내 소개");
    await userEvent.click(button("저장"));
    const alert = await screen.findByRole("alert");
    return { ...app, alert };
  }

  it("바뀐 항목을 알리고, 유지하면 최신 시각으로 다시 저장한다", async () => {
    const { alert, calls } = await openConflict();
    expect(alert).toHaveFocus();
    expect(within(alert).getByRole("heading", { name: TITLE })).toBeInTheDocument();
    expect(within(alert).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "한 줄 소개: 남이 고친 소개 (내가 고친 항목과 겹침)",
      "버전: 1.3.0",
    ]);
    expect(field("한 줄 소개 필수")).toHaveValue("내 소개");

    // 고르기 전에는 저장하지 않는다.
    await userEvent.click(button("저장"));
    expect(alert).toHaveFocus();
    expect(sentBody(calls, "PATCH")).toHaveLength(1);

    await userEvent.click(button("내 수정을 유지하고 계속"));
    expect(screen.getByText("확인한 뒤 저장을 눌러 주세요.")).toHaveFocus();
    expect(field("한 줄 소개 필수")).toHaveValue("내 소개");
    expect(field("버전")).toHaveValue("1.3.0");
    expect(sentBody(calls, "PATCH")).toHaveLength(1);

    await userEvent.click(button("저장"));
    await heading("MyTool");
    expect(sentBody(calls, "PATCH")[1]).toEqual({
      summary: "내 소개",
      expected_updated_at: LATER,
    });
  });

  it("남이 바꾼 공개 범위를 알리고, 내가 고치지 않았으면 최신 값을 따른다", async () => {
    const { alert, calls } = await openConflict({
      [GET]: [found({ visibility: "public" }), found({ ...latest, visibility: "private" })],
    });
    expect(alert).toHaveTextContent("공개 범위: 비공개");

    await userEvent.click(button("내 수정을 유지하고 계속"));
    expect(radio("비공개")).toBeChecked();
    await userEvent.click(button("저장"));

    await heading("MyTool");
    expect(sentBody(calls, "PATCH")[1]).not.toHaveProperty("visibility");
  });

  it("공개 범위를 함께 고쳤으면 겹침을 알리고 내 선택을 남긴다", async () => {
    const { calls } = await openEdit({
      [GET]: [found(), found({ visibility: "public", updated_at: LATER })],
      [PATCH]: [conflicted, found({ visibility: "members" })],
    });
    await userEvent.click(radio("회원 공개"));
    await userEvent.click(button("저장"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "공개 범위: 전체 공개 (내가 고친 항목과 겹침)",
    );

    await userEvent.click(button("내 수정을 유지하고 계속"));
    expect(radio("회원 공개")).toBeChecked();
    await userEvent.click(button("저장"));

    await heading("MyTool");
    expect(sentBody(calls, "PATCH")[1]).toEqual({
      visibility: "members",
      expected_updated_at: LATER,
    });
  });

  it("버리면 최신 내용으로 채우고 h1로 간다", async () => {
    await openConflict();
    await userEvent.click(button("내 수정을 버리고 최신 내용 보기"));
    expect(await heading("프로그램 수정")).toHaveFocus();
    expect(field("한 줄 소개 필수")).toHaveValue("남이 고친 소개");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("최신 내용이 내 입력과 같으면 저장된 것으로 본다", async () => {
    await openEdit({
      [GET]: [found(), found({ summary: "내 소개", updated_at: LATER })],
      [PATCH]: [conflicted],
    });
    await replaceText("한 줄 소개 필수", "내 소개");
    await userEvent.click(button("저장"));
    await heading("MyTool");
    expect(screen.getByText("저장했습니다.")).toBeInTheDocument();
  });

  it("최신 내용을 받지 못하면 입력을 남기고 다시 시도할 수 있다", async () => {
    const { alert } = await openConflict({
      [GET]: [found(), offline, found(latest)],
      [PATCH]: [conflicted],
    });
    expect(alert).toHaveTextContent("최신 내용을 불러오지 못했습니다.");
    await userEvent.click(button("다시 시도"));
    expect(await screen.findByRole("heading", { name: TITLE })).toBeInTheDocument();
    expect(field("한 줄 소개 필수")).toHaveValue("내 소개");
  });
});

describe("비공개 저장소의 내용으로 만든 프로그램의 공개 범위를 넓힐 때", () => {
  const refused = () => errorResponse(409, "PRIVATE_SOURCE_CONFIRM_REQUIRED");

  it("확인하면 같은 값에 확인을 더해 다시 저장하고, 작업은 보내지 않는다", async () => {
    const { calls } = await openEdit({ [PATCH]: [refused, found({ visibility: "members" })] });
    await userEvent.click(radio("회원 공개"));
    await userEvent.click(button("저장"));

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(
      "저장하면 로그인한 회원이 저장소 주소와 정리한 내용을 볼 수 있습니다.",
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await userEvent.click(button("확인하고 저장"));
    await heading("MyTool");
    const body = { visibility: "members", expected_updated_at: program.updated_at };
    expect(sentBody(calls, "PATCH")).toEqual([body, { ...body, confirm_private_source: true }]);
  });

  it("취소하면 입력을 남기고 공개 범위로 간다", async () => {
    const { calls } = await openEdit({ [PATCH]: [refused] });
    await userEvent.click(radio("전체 공개"));
    await userEvent.click(button("저장"));
    await screen.findByRole("dialog");
    expect(button("취소")).toHaveFocus();
    await userEvent.click(button("취소"));
    expect(radio("전체 공개")).toHaveFocus();
    expect(radio("전체 공개")).toBeChecked();
    expect(sentBody(calls, "PATCH")).toHaveLength(1);
  });

  it("확인한 저장이 충돌하면 대화 상자를 닫고 충돌을 알린다", async () => {
    await openEdit({
      [GET]: [found(), found({ name: "남이 바꾼 이름", updated_at: "2026-12-25T11:00:00.000Z" })],
      [PATCH]: [refused, () => errorResponse(409, "EDIT_CONFLICT")],
    });
    await userEvent.click(radio("전체 공개"));
    await userEvent.click(button("저장"));
    await userEvent.click(await screen.findByRole("button", { name: "확인하고 저장" }));
    expect(await screen.findByRole("alert")).toHaveFocus();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("같은 GitHub 주소", () => {
  const URL_A = "https://github.com/example/mytool";
  const URL_B = "https://github.com/example/other";
  const TITLE = "같은 GitHub 주소로 등록한 프로그램이 있습니다";
  const LATER = "2026-12-25T11:00:00.000Z";
  const other = { id: "0193-other", name: "사진 도구", type: "app", owner: { name: "김영희" } };
  const duplicated =
    (programs: unknown[] = [other]) =>
    () =>
      Response.json(
        {
          error: {
            code: "DUPLICATE_GITHUB_URL",
            message: "서버 문구",
            fields: {},
            details: { programs },
            request_id: "req-1",
          },
        },
        { status: 409 },
      );
  const notice = () => screen.queryByRole("heading", { name: TITLE });

  async function openNewDuplicate(answers: Parameters<typeof stubApi>[0] = {}) {
    const app = await openNew({ [POST]: [duplicated(), created], ...answers });
    await fillRequired("로컬 프로그램");
    await userEvent.type(field("GitHub 주소"), URL_A);
    await userEvent.click(button("프로그램 등록"));
    return { ...app, alert: await screen.findByRole("alert") };
  }

  async function openEditDuplicate(answers: Parameters<typeof stubApi>[0] = {}) {
    const app = await openEdit({
      [PATCH]: [duplicated(), found({ github_url: URL_A })],
      ...answers,
    });
    await userEvent.type(field("GitHub 주소"), URL_A);
    await userEvent.click(button("저장"));
    return { ...app, alert: await screen.findByRole("alert") };
  }

  it("등록하기 전에 알리고, 확인하면 지금 입력값을 한 번 더 보낸다", async () => {
    const { alert, calls } = await openNewDuplicate();
    expect(alert).toHaveFocus();
    expect(within(alert).getByRole("heading", { name: TITLE })).toBeInTheDocument();
    const link = within(alert).getByRole("link", {
      name: "사진 도구 · 앱 · 등록자 김영희 (새 탭)",
    });
    expect(link).toHaveAttribute("href", "/programs/0193-other");
    expect(link).toHaveAttribute("target", "_blank");
    expect(alert).toHaveTextContent("계속하면 같은 주소로 하나 더 등록됩니다.");
    expect(alert).not.toHaveTextContent("최근 수정한");
    expect(alert).not.toHaveTextContent("req-1");
    expect(sentBody(calls, "POST")[0]).not.toHaveProperty("confirm_duplicate");

    // 알림을 본 뒤에 고친 다른 값도 화면에 보이는 그대로 보낸다.
    await userEvent.click(radio("회원 공개"));
    await userEvent.click(button("그래도 등록"));

    await heading("MyTool");
    expect(sentBody(calls, "POST")).toHaveLength(2);
    expect(sentBody(calls, "POST")[1]).toEqual({
      ...sentBody(calls, "POST")[0],
      visibility: "members",
      confirm_duplicate: true,
    });
  });

  it("수정이면 바뀐 항목과 확인만 보낸다", async () => {
    const { alert, calls } = await openEditDuplicate();
    expect(alert).toHaveTextContent("계속하면 같은 주소를 함께 쓰게 됩니다.");

    await userEvent.click(button("그래도 저장"));

    await heading("MyTool");
    const body = { github_url: URL_A, expected_updated_at: program.updated_at };
    expect(sentBody(calls, "PATCH")).toEqual([body, { ...body, confirm_duplicate: true }]);
  });

  it("5개면 더 있을 수 있다고 알린다", async () => {
    const five = Array.from({ length: 5 }, (_, index) => ({ ...other, id: `${index}` }));
    const { alert } = await openNewDuplicate({ [POST]: [duplicated(five)] });
    expect(within(alert).getAllByRole("link")).toHaveLength(5);
    expect(alert).toHaveTextContent("최근 수정한 5개까지 표시합니다.");
  });

  it("주소 고치기는 입력란으로 가고, 고치면 되돌려도 안내와 확인이 돌아오지 않는다", async () => {
    const { calls } = await openNewDuplicate({ [POST]: [duplicated(), duplicated()] });
    await userEvent.click(button("주소 고치기"));
    expect(field("GitHub 주소")).toHaveFocus();
    expect(notice()).toBeInTheDocument();

    await userEvent.keyboard("x");
    expect(notice()).not.toBeInTheDocument();
    await userEvent.keyboard("{Backspace}");
    expect(field("GitHub 주소")).toHaveValue(URL_A);
    expect(notice()).not.toBeInTheDocument();

    await userEvent.click(button("프로그램 등록"));
    await screen.findByRole("heading", { name: TITLE });
    expect(sentBody(calls, "POST")[1]).not.toHaveProperty("confirm_duplicate");
  });

  it("일반 저장 버튼은 확인을 보내지 않고, 다시 알리면 초점을 옮긴다", async () => {
    const { calls } = await openNewDuplicate({ [POST]: [duplicated()] });
    await userEvent.click(button("프로그램 등록"));
    await waitFor(() => expect(sentBody(calls, "POST")).toHaveLength(2));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveFocus());
    expect(sentBody(calls, "POST")[1]).not.toHaveProperty("confirm_duplicate");
  });

  it("확인해도 입력을 다시 검사한다", async () => {
    const { calls } = await openNewDuplicate();
    await userEvent.clear(field("이름 필수"));
    await userEvent.click(button("그래도 등록"));
    await waitFor(() => expect(field("이름 필수")).toHaveFocus());
    expect(sentBody(calls, "POST")).toHaveLength(1);
  });

  it("보내는 동안 초점을 지키고 주소를 바꿀 수 없으며, 연달아 눌러도 한 번만 보낸다", async () => {
    const { answer, promise } = heldResponse();
    const { calls } = await openNewDuplicate({ [POST]: [duplicated(), () => promise] });
    const confirm = button("그래도 등록");
    confirm.focus();
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    await waitFor(() => expect(button("프로그램 등록 중…")).toHaveFocus());
    await userEvent.type(field("GitHub 주소"), "x");
    expect(field("GitHub 주소")).toHaveValue(URL_A);

    await answer(created());
    await heading("MyTool");
    expect(sentBody(calls, "POST")).toHaveLength(2);
  });

  it("확인한 등록의 응답을 잃으면 다음 저장은 다시 확인받는다", async () => {
    const { calls } = await openNewDuplicate({ [POST]: [duplicated(), offline, duplicated()] });
    await userEvent.click(button("그래도 등록"));
    expect(await screen.findByText(/이미 등록되었을 수 있습니다/)).toBeInTheDocument();

    await userEvent.click(button("프로그램 등록"));
    await screen.findByRole("heading", { name: TITLE });
    expect(sentBody(calls, "POST").map((body) => body.confirm_duplicate)).toEqual([
      undefined,
      true,
      undefined,
    ]);
  });

  it("확인한 수정이 저장됐는데 응답을 잃으면, 다시 저장할 때 저장된 것으로 본다", async () => {
    const { calls, router } = await openEditDuplicate({
      [GET]: [found(), found({ github_url: URL_A, updated_at: LATER })],
      [PATCH]: [duplicated(), offline, () => errorResponse(409, "EDIT_CONFLICT")],
    });
    await userEvent.click(button("그래도 저장"));
    await screen.findByText(/서버에 연결하지 못했습니다/);
    expect(notice()).not.toBeInTheDocument();

    await userEvent.click(button("저장"));
    await heading("MyTool");
    expect(screen.getByText("저장했습니다.")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(DETAIL);
    const body = { github_url: URL_A, expected_updated_at: program.updated_at };
    expect(sentBody(calls, "PATCH")).toEqual([
      body,
      { ...body, confirm_duplicate: true },
      body,
    ]);
  });

  it("확인한 수정이 저장되지 않고 응답을 잃으면, 다시 저장할 때 다시 확인받는다", async () => {
    const { calls } = await openEditDuplicate({
      [PATCH]: [duplicated(), offline, duplicated(), found({ github_url: URL_A })],
    });
    await userEvent.click(button("그래도 저장"));
    await screen.findByText(/서버에 연결하지 못했습니다/);

    await userEvent.click(button("저장"));
    await screen.findByRole("heading", { name: TITLE });
    expect(screen.getByRole("alert")).toHaveFocus();
    expect(field("GitHub 주소")).toHaveValue(URL_A);
    const body = { github_url: URL_A, expected_updated_at: program.updated_at };
    const confirmed = { ...body, confirm_duplicate: true };
    expect(sentBody(calls, "PATCH")).toEqual([body, confirmed, body]);

    await userEvent.click(button("그래도 저장"));
    await heading("MyTool");
    expect(sentBody(calls, "PATCH")[3]).toEqual(confirmed);
  });

  it("종류를 바꾸는 저장이면 지워지는 값도 확인한 뒤에 보낸다", async () => {
    const { calls } = await openEditDuplicate();
    await userEvent.click(radio("웹사이트"));
    await userEvent.type(field("접속 주소 필수"), "https://example.com");

    await userEvent.click(button("그래도 저장"));
    await screen.findByRole("dialog", { name: "종류를 바꿔 저장할까요?" });
    await userEvent.keyboard("{Escape}");
    expect(sentBody(calls, "PATCH")).toHaveLength(1);
    expect(notice()).toBeInTheDocument();

    await userEvent.click(button("그래도 저장"));
    await userEvent.click(await screen.findByRole("button", { name: "바꿔서 저장" }));
    await heading("MyTool");
    expect(sentBody(calls, "PATCH")[1]).toMatchObject({
      type: "website",
      github_url: URL_A,
      confirm_duplicate: true,
    });
  });

  it("종류 확인을 취소한 뒤 주소를 고쳐 저장하면 앞의 확인을 쓰지 않는다", async () => {
    const { calls } = await openEditDuplicate();
    await userEvent.click(radio("웹사이트"));
    await userEvent.type(field("접속 주소 필수"), "https://example.com");
    await userEvent.click(button("그래도 저장"));
    await screen.findByRole("dialog", { name: "종류를 바꿔 저장할까요?" });
    await userEvent.keyboard("{Escape}");
    await replaceText("GitHub 주소", URL_B);

    await userEvent.click(button("저장"));
    await userEvent.click(await screen.findByRole("button", { name: "바꿔서 저장" }));
    await heading("MyTool");
    expect(sentBody(calls, "PATCH")[1]).toMatchObject({ github_url: URL_B });
    expect(sentBody(calls, "PATCH")[1]).not.toHaveProperty("confirm_duplicate");
  });

  it("확인한 저장이 충돌하면 최신 내용을 보여 주고, 다음 저장은 확인을 보내지 않는다", async () => {
    const { calls } = await openEditDuplicate({
      [GET]: [found({ visibility: "public" }), found({ updated_at: LATER })],
      [PATCH]: [
        duplicated(),
        () => errorResponse(409, "EDIT_CONFLICT"),
        duplicated(),
        found({ github_url: URL_A }),
      ],
    });
    await userEvent.click(button("그래도 저장"));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("공개 범위: 비공개"),
    );
    expect(notice()).not.toBeInTheDocument();

    await userEvent.click(button("내 수정을 유지하고 계속"));
    expect(radio("비공개")).toBeChecked();
    await userEvent.click(button("저장"));
    await screen.findByRole("heading", { name: TITLE });
    const body = { github_url: URL_A, expected_updated_at: LATER };
    expect(sentBody(calls, "PATCH")[2]).toEqual(body);

    await userEvent.click(button("그래도 저장"));
    await heading("MyTool");
    expect(sentBody(calls, "PATCH")[3]).toEqual({ ...body, confirm_duplicate: true });
  });

  it("충돌 뒤 다시 시도할 때도 앞의 확인을 쓰지 않는다", async () => {
    const { calls } = await openEditDuplicate({
      [GET]: [found(), offline],
      [PATCH]: [duplicated(), () => errorResponse(409, "EDIT_CONFLICT")],
    });
    await userEvent.click(button("그래도 저장"));
    await userEvent.click(await screen.findByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(sentBody(calls, "PATCH")).toHaveLength(3));
    expect(sentBody(calls, "PATCH")[2]).not.toHaveProperty("confirm_duplicate");
  });

  it("로그인이 끝났다가 돌아오면 입력만 살리고 확인은 다시 받는다", async () => {
    let expired = false;
    const { calls } = await openNewDuplicate({
      "GET /api/me": [() => (expired ? signedOut() : signedIn())],
      "POST /api/auth/login": [
        () => {
          expired = false;
          return signedIn();
        },
      ],
      [POST]: [
        duplicated(),
        () => {
          expired = true;
          return signedOut();
        },
        duplicated(),
      ],
    });
    await userEvent.click(button("그래도 등록"));
    await heading("로그인");
    await userEvent.type(screen.getByLabelText("이메일"), "user@example.com");
    await userEvent.type(screen.getByLabelText("비밀번호"), "pw{Enter}");
    await heading("프로그램 등록");
    expect(field("GitHub 주소")).toHaveValue(URL_A);
    expect(notice()).not.toBeInTheDocument();

    await userEvent.click(button("프로그램 등록"));
    await screen.findByRole("heading", { name: TITLE });
    const sent = calls.filter(([path, init]) => path === "/api/programs" && init?.method === "POST");
    expect(sent).toHaveLength(3);
    expect(JSON.parse(String(sent[2]![1]?.body))).not.toHaveProperty("confirm_duplicate");
  });
});
