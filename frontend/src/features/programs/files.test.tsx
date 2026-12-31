import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";

import {
  errorResponse,
  type FakeUpload,
  member,
  preloadPages,
  program,
  renderApp,
  stubApi,
  stubUploads,
} from "../../test-utils";
import type { Me } from "../auth/session";
import type { FileKind, Program, ProgramFile } from "./program";

beforeAll(() => preloadPages());

const DETAIL = `/programs/${program.id}`;
const EDIT = `${DETAIL}/edit`;
const GET = `GET /api/programs/${program.id}`;
const PATCH = `PATCH /api/programs/${program.id}`;
const POST = "POST /api/programs";
const MB = 1024 ** 2;
const NETWORK = "올리지 못했습니다. 인터넷 연결과 파일을 확인하고 다시 시도해 주세요.";

const signedOut = () => errorResponse(401, "UNAUTHENTICATED");
const heading = (name: string) => screen.findByRole("heading", { level: 1, name });
const button = (name: string) => screen.getByRole("button", { name });
const field = (name: string) => screen.getByRole("textbox", { name });

function makeFile(name: string, size = 100) {
  const file = new File(["x"], name);
  Object.defineProperty(file, "size", { value: size });
  return file;
}
const stored = (kind: FileKind, id: string, name: string | null = null, size = 100) =>
  ({
    id,
    kind,
    original_name: name,
    size,
    sha256: "0".repeat(64),
    created_at: "2026-12-25T10:00:00.000Z",
  }) satisfies ProgramFile;
const errorBody = (code: string, fields = {}) => ({
  error: { code, message: `${code} 문구`, fields, request_id: "req-1" },
});

const pick = (kind: FileKind, ...files: File[]) =>
  userEvent.upload(
    document.querySelector<HTMLInputElement>(`input[data-kind=${kind}]`)!,
    files,
    { applyAccept: false },
  );
const nameOf = (upload: FakeUpload) => new URL(upload.url, "http://x").searchParams;

/** 서버의 프로그램과 회원. 시험이 바꾸면 다음 조회부터 답이 바뀐다. */
async function open(path: string, initial: Partial<Program> = {}, me: Me = member) {
  const server = {
    program: { ...program, ...initial },
    me: me as Me | null,
    offline: false,
  };
  const uploads = stubUploads();
  const stub = stubApi({
    "GET /api/me": [() => (server.me ? Response.json(server.me) : signedOut())],
    [GET]: [
      () =>
        server.offline
          ? Promise.reject<Response>(new TypeError("Failed to fetch"))
          : Response.json(server.program),
    ],
    [POST]: [() => Response.json(server.program, { status: 201 })],
    [PATCH]: [() => Response.json(server.program)],
    "POST /api/auth/login": [
      () => {
        server.me = me;
        return Response.json(me);
      },
    ],
  });
  const app = renderApp(path);
  await heading(path === EDIT ? "프로그램 수정" : "프로그램 등록");

  const nth = async (index: number) => {
    await waitFor(() => expect(uploads.length).toBeGreaterThan(index));
    return uploads[index]!;
  };
  /** 올리기가 성공하면 서버의 프로그램에도 생긴다. */
  async function succeed(index: number, file: ProgramFile) {
    const upload = await nth(index);
    if (file.kind === "icon") server.program = { ...server.program, icon: file };
    else {
      const list = file.kind === "screenshot" ? "screenshots" : "installers";
      server.program = { ...server.program, [list]: [...server.program[list], file] };
    }
    await act(async () => upload.answer(201, file));
  }
  return { server, uploads, nth, succeed, ...stub, ...app };
}

async function fillRequired(type = "로컬 프로그램") {
  await userEvent.click(screen.getByRole("radio", { name: type }));
  await userEvent.type(field("이름 필수"), "MyTool");
  await userEvent.type(field("한 줄 소개 필수"), "소개");
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "상태 필수" }), "운영 중");
}
const goHome = () => userEvent.click(screen.getAllByRole("link", { name: "프로그램" })[0]!);

async function logIn() {
  await heading("로그인");
  await userEvent.type(screen.getByLabelText("이메일"), "user@example.com");
  await userEvent.type(screen.getByLabelText("비밀번호"), "pw{Enter}");
}

describe("등록 화면의 파일", () => {
  it("고르기만 하고, 걸린 파일은 이유와 함께 남긴다", async () => {
    const { uploads } = await open("/programs/new");
    expect(screen.queryByRole("button", { name: "설치 파일 추가" })).not.toBeInTheDocument();

    await pick("screenshot", makeFile("a.png", 2 * MB), makeFile("b.gif"));
    expect(screen.getByText("a.png")).toBeInTheDocument();
    expect(screen.getByText("2MB")).toBeInTheDocument();
    expect(screen.getByText("오류: 올릴 수 없는 파일 형식입니다.")).toBeInTheDocument();
    expect(button("스크린샷 추가")).toHaveAccessibleDescription(
      "PNG, JPG, WebP. 한 장에 10MB, 10장까지. 스크린샷 1 / 10장",
    );

    await userEvent.click(button("b.gif 빼기"));
    expect(screen.queryByText("b.gif")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "스크린샷" })).toHaveFocus();

    // 아이콘은 하나뿐이다.
    await pick("icon", makeFile("1.png"));
    await pick("icon", makeFile("2.png"));
    expect(screen.queryByText("1.png")).not.toBeInTheDocument();
    expect(button("아이콘 바꾸기")).toBeInTheDocument();
    expect(uploads).toEqual([]);
  });

  it("앞의 파일을 빼면 개수에 걸렸던 파일이 풀린다", async () => {
    await open("/programs/new");
    await pick("screenshot", ...Array.from({ length: 11 }, (_, i) => makeFile(`${i}.png`)));
    const error = "오류: 스크린샷은 10장까지 올릴 수 있습니다.";
    expect(screen.getAllByText(error)).toHaveLength(1);
    await userEvent.click(button("3.png 빼기"));
    expect(screen.queryByText(error)).not.toBeInTheDocument();
  });

  it("고른 파일만 있어도 나갈 때 묻는다", async () => {
    await open("/programs/new");
    await pick("icon", makeFile("icon.png"));
    await goHome();
    expect(
      await screen.findByRole("dialog", { name: "저장하지 않고 나갈까요?" }),
    ).toBeInTheDocument();
  });

  it("등록한 뒤 아이콘, 스크린샷, 설치 파일 순으로 하나씩 올리고 상세로 간다", async () => {
    const { uploads, nth, succeed, router } = await open("/programs/new");
    await fillRequired();
    await pick("installer", makeFile("도구 1.zip"));
    await pick("screenshot", makeFile("shot.png"));
    await pick("icon", makeFile("icon.png"));
    await userEvent.click(button("프로그램 등록"));

    expect(await heading("프로그램을 등록했습니다")).toHaveFocus();
    expect(router.state.location.pathname).toBe("/programs/new");
    expect(
      screen.getByText(
        "파일 3개를 올리는 중입니다. 다 올릴 때까지 이 화면을 닫지 마세요.",
      ),
    ).toBeInTheDocument();
    const first = await nth(0);
    expect(first.method).toBe("POST");
    expect(first.url).toMatch(`/api/programs/${program.id}/files?`);
    expect(first.headers["Content-Type"]).toBe("application/octet-stream");
    expect(first.body).toBeInstanceOf(File);
    expect(uploads).toHaveLength(1);

    await succeed(0, stored("icon", "i1"));
    expect(screen.getByText("3개 중 1개를 올렸습니다.")).toHaveAttribute("role", "status");
    await succeed(1, stored("screenshot", "s1"));
    await succeed(2, stored("installer", "f1", "도구 1.zip"));

    expect(await heading("MyTool")).toHaveFocus();
    expect(screen.getByText("프로그램을 등록하고 파일 3개를 올렸습니다.")).toBeInTheDocument();
    expect(router.state.historyAction).toBe("REPLACE");
    expect(uploads.map((upload) => Object.fromEntries(nameOf(upload)))).toEqual([
      { kind: "icon", filename: "icon.png" },
      { kind: "screenshot", filename: "shot.png" },
      { kind: "installer", filename: "도구 1.zip" },
    ]);
  });

  it("걸린 파일과 웹사이트의 설치 파일은 올리지 않는다", async () => {
    const { uploads, router } = await open("/programs/new");
    await fillRequired();
    await pick("installer", makeFile("a.zip"));
    await pick("icon", makeFile("a.svg"));
    await userEvent.click(screen.getByRole("radio", { name: "웹사이트" }));
    expect(screen.getByText("고른 설치 파일은 올리지 않습니다.")).toBeInTheDocument();
    await userEvent.type(field("접속 주소 필수"), "https://example.com");
    await userEvent.click(button("프로그램 등록"));

    await heading("MyTool");
    expect(screen.getByText("프로그램을 등록했습니다.")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(DETAIL);
    expect(uploads).toEqual([]);
  });

  it("등록하지 못하면 고른 파일을 남긴다", async () => {
    const { uploads } = await open("/programs/new");
    await fillRequired();
    await pick("icon", makeFile("icon.png"));
    await userEvent.type(field("GitHub 주소"), "https://example.com");
    await userEvent.click(button("프로그램 등록"));
    await waitFor(() => expect(field("GitHub 주소")).toHaveFocus());
    expect(screen.getByText("icon.png")).toBeInTheDocument();
    expect(uploads).toEqual([]);
  });

  it("일부가 실패하면 머물고, 다시 시도해 모두 올리면 상세로 간다", async () => {
    const { calls, nth, succeed, router } = await open("/programs/new");
    await fillRequired();
    await pick("screenshot", makeFile("1.png"), makeFile("2.png"), makeFile("3.png"));
    await userEvent.click(button("프로그램 등록"));
    await succeed(0, stored("screenshot", "s1"));
    const second = await nth(1);
    await act(async () => second.disconnect());

    expect(await screen.findByText(`오류: ${NETWORK}`)).toBeInTheDocument();
    expect(
      screen.getByText("파일 2개를 올리지 못했습니다. 프로그램은 등록되었습니다."),
    ).toBeInTheDocument();
    expect(screen.getByText("올리지 않았습니다.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "프로그램 보기" })).toHaveAttribute("href", DETAIL);
    expect(screen.getByRole("link", { name: "수정 화면으로" })).toHaveAttribute("href", EDIT);
    expect(screen.queryByRole("button", { name: "프로그램 등록" })).not.toBeInTheDocument();

    await userEvent.click(button("2.png 다시 시도"));
    await succeed(2, stored("screenshot", "s2"));
    await userEvent.click(button("3.png 빼기"));
    await heading("MyTool");
    expect(screen.getByText("프로그램을 등록하고 파일 2개를 올렸습니다.")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(DETAIL);
    expect(calls.filter(([path]) => path === "/api/programs")).toHaveLength(1);
  });

  it("올리다 나가려 하면 묻고, 나가면 멈춘다", async () => {
    const { uploads, nth } = await open("/programs/new");
    await fillRequired();
    await pick("screenshot", makeFile("1.png"), makeFile("2.png"));
    await userEvent.click(button("프로그램 등록"));
    const first = await nth(0);

    await goHome();
    const dialog = await screen.findByRole("dialog", { name: "파일을 올리는 중입니다" });
    expect(dialog).toHaveAccessibleDescription(
      "나가면 올리던 파일과 남은 파일은 올라가지 않습니다.",
    );
    expect(within(dialog).getByRole("button", { name: "계속 올리기" })).toHaveFocus();
    await userEvent.click(within(dialog).getByRole("button", { name: "계속 올리기" }));
    expect(first.aborted).toBe(false);

    await goHome();
    await userEvent.click(await screen.findByRole("button", { name: "나가기" }));
    await heading("프로그램");
    expect(first.aborted).toBe(true);
    expect(uploads).toHaveLength(1);
  });

  it("묻는 동안 다 올렸으면 대답할 때까지 옮기지 않는다", async () => {
    const { succeed, nth } = await open("/programs/new");
    await fillRequired();
    await pick("icon", makeFile("icon.png"));
    await userEvent.click(button("프로그램 등록"));
    await nth(0);
    await goHome();
    await screen.findByRole("dialog", { name: "파일을 올리는 중입니다" });
    await succeed(0, stored("icon", "i1"));
    expect(screen.getByRole("dialog", { name: "파일을 올리는 중입니다" })).toBeInTheDocument();
    await userEvent.click(button("계속 올리기"));
    await heading("MyTool");
  });

  it("올리다 로그인이 끝나면, 돌아왔을 때 등록 양식이 아니라 수정 화면을 연다", async () => {
    const { server, uploads, nth, calls } = await open("/programs/new");
    await fillRequired();
    await pick("screenshot", makeFile("1.png"), makeFile("2.png"));
    await userEvent.click(button("프로그램 등록"));
    const first = await nth(0);
    server.me = null;
    await act(async () => first.answer(401, errorBody("UNAUTHENTICATED")));
    await logIn();

    await heading("프로그램 수정");
    expect(
      screen.getByText("프로그램은 등록되었습니다. 올리지 못한 파일은 다시 골라 주세요."),
    ).toBeInTheDocument();
    expect(uploads).toHaveLength(1);
    expect(calls.filter(([path]) => path === "/api/programs")).toHaveLength(1);
  });

  it("다시 할 수 없는 실패만 남은 채 로그인이 끝나도 등록 양식을 다시 열지 않는다", async () => {
    const { server, nth, queryClient, calls } = await open("/programs/new");
    await fillRequired();
    await pick("icon", makeFile("icon.png"));
    await userEvent.click(button("프로그램 등록"));
    const upload = await nth(0);
    await act(async () => upload.answer(415, errorBody("FILE_TYPE_NOT_ALLOWED")));
    await screen.findByRole("link", { name: "프로그램 보기" });
    server.me = null;
    await act(() => queryClient.refetchQueries({ queryKey: ["me"] }));
    await logIn();

    await heading("프로그램 수정");
    expect(
      screen.getByText("프로그램은 등록되었습니다. 올리지 못한 파일은 다시 골라 주세요."),
    ).toBeInTheDocument();
    expect(calls.filter(([path]) => path === "/api/programs")).toHaveLength(1);
  });

  it("다 올리고 나갈지 묻는 동안 로그인이 끝나면 파일을 다시 고르라고 하지 않는다", async () => {
    const { server, nth, succeed, queryClient } = await open("/programs/new");
    await fillRequired();
    await pick("icon", makeFile("icon.png"));
    await userEvent.click(button("프로그램 등록"));
    await nth(0);
    await goHome();
    await screen.findByRole("dialog", { name: "파일을 올리는 중입니다" });
    await succeed(0, stored("icon", "i1"));
    server.me = null;
    await act(() => queryClient.refetchQueries({ queryKey: ["me"] }));
    await logIn();

    await heading("프로그램 수정");
    expect(screen.getByText("프로그램은 등록되었습니다.")).toBeInTheDocument();
  });

  it("양식을 쓰다 로그인이 끝나면 입력은 살리고 파일은 다시 고르라고 알린다", async () => {
    const { server } = await open("/programs/new");
    await fillRequired();
    await pick("icon", makeFile("icon.png"));
    server.me = null;
    await userEvent.click(button("프로그램 등록"));
    await logIn();

    await heading("프로그램 등록");
    expect(field("이름 필수")).toHaveValue("MyTool");
    expect(
      screen.getByText(
        "로그인하기 전에 입력하던 내용을 되살렸습니다. 파일은 다시 골라 주세요.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("icon.png")).not.toBeInTheDocument();
  });
});

describe("수정 화면의 올리기", () => {
  it("고르면 바로 올리고 진행률을 보여 준 뒤 목록과 용량을 바꾼다", async () => {
    const { server, nth, succeed } = await open(EDIT);
    await pick("installer", makeFile("mytool.zip", 100 * MB));

    const upload = await nth(0);
    expect(nameOf(upload).get("kind")).toBe("installer");
    await act(async () => upload.progress(42 * MB));
    const bar = screen.getByRole("progressbar", { name: "mytool.zip 올리기" });
    expect(bar).toHaveAttribute("value", "42");
    expect(screen.getByText("42% · 42MB / 100MB")).toBeInTheDocument();

    button("mytool.zip 취소").focus();
    await act(async () => upload.upload.onload!());
    expect(screen.getByText("파일을 확인하는 중…")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("value");
    // 버튼이 사라져도 초점은 그 줄에 남는다.
    expect(document.activeElement).toHaveTextContent("mytool.zip");
    expect(document.activeElement).not.toBe(document.body);

    server.me = { ...member, storage: { ...member.storage, used_bytes: 100 * MB } };
    await succeed(0, stored("installer", "f1", "mytool.zip", 100 * MB));
    expect(await screen.findByText("100MB · 2026년 12월 25일")).toBeInTheDocument();
    expect(screen.getByText("올렸습니다.")).toBeInTheDocument();
    expect(screen.getByText("1개 중 1개를 올렸습니다.")).toBeInTheDocument();
    expect(await screen.findByText("100MB / 2GB 사용")).toBeInTheDocument();
  });

  it("걸린 파일은 남기고 나머지는 올린다", async () => {
    const { uploads } = await open(EDIT);
    await pick("installer", makeFile("big.zip", 501 * MB), makeFile("ok.zip"));
    expect(
      screen.getByText("오류: 파일이 너무 큽니다. 최대 500MB까지 올릴 수 있습니다."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "big.zip 다시 시도" })).not.toBeInTheDocument();
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(nameOf(uploads[0]!).get("filename")).toBe("ok.zip");
    await userEvent.click(button("big.zip 빼기"));
    expect(screen.queryByText("big.zip")).not.toBeInTheDocument();
  });

  it("거절된 파일만 실패하고 다음 파일로 계속한다", async () => {
    const { nth, uploads } = await open(EDIT);
    await pick("installer", makeFile("1.zip"), makeFile("2.zip"), makeFile("3.zip"));
    const first = await nth(0);
    await act(async () => first.answer(415, errorBody("FILE_TYPE_NOT_ALLOWED")));
    expect(await screen.findByText("오류: FILE_TYPE_NOT_ALLOWED 문구")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "1.zip 다시 시도" })).not.toBeInTheDocument();
    const second = await nth(1);
    await act(async () => second.answer(413, errorBody("QUOTA_EXCEEDED")));
    expect(button("2.zip 다시 시도")).toBeInTheDocument();
    await waitFor(() => expect(uploads).toHaveLength(3));
  });

  it("서버가 거절한 파일은 개수에서 빼고, 개수에 걸렸던 파일을 이어서 올린다", async () => {
    const { nth, uploads } = await open(EDIT, {
      screenshots: Array.from({ length: 8 }, (_, i) => stored("screenshot", `s${i}`)),
    });
    await pick(
      "screenshot",
      ...["fake.png", "2.png", "3.png", "4.png"].map((name) => makeFile(name)),
    );
    const limit = "오류: 스크린샷은 10장까지 올릴 수 있습니다.";
    expect(screen.getAllByText(limit)).toHaveLength(2);

    const fake = await nth(0);
    await act(async () => fake.answer(415, errorBody("FILE_TYPE_NOT_ALLOWED")));
    // 빈자리는 하나이므로 하나만 풀린다.
    await waitFor(() => expect(screen.getAllByText(limit)).toHaveLength(1));
    expect(button("4.png 다시 시도")).toBeInTheDocument();
    expect(nameOf(await nth(1)).get("filename")).toBe("2.png");
    await act(async () => uploads[1]!.answer(201, stored("screenshot", "n2")));
    expect(nameOf(await nth(2)).get("filename")).toBe("3.png");
  });

  it("개수를 넘으면 같은 종류만 멈춘다", async () => {
    const { nth } = await open(EDIT);
    await pick("screenshot", makeFile("1.png"), makeFile("2.png"));
    await pick("installer", makeFile("a.zip"));
    const first = await nth(0);
    await act(async () => first.answer(409, errorBody("FILE_COUNT_EXCEEDED")));
    expect(nameOf(await nth(1)).get("filename")).toBe("a.zip");
    expect(screen.getByText("올리지 않았습니다.")).toBeInTheDocument();
  });

  it("기다리는 파일을 빼면 올리지 않고, 취소하면 다시 시도할 수 있다", async () => {
    const { uploads, nth } = await open(EDIT);
    await pick("screenshot", makeFile("1.png"), makeFile("2.png"));
    const first = await nth(0);
    expect(screen.getByText("기다리는 중")).toBeInTheDocument();
    await userEvent.click(button("2.png 빼기"));
    await userEvent.click(button("1.png 취소"));
    expect(first.aborted).toBe(true);
    expect(await screen.findByText("올리지 않았습니다.")).toBeInTheDocument();
    expect(uploads).toHaveLength(1);
    await userEvent.click(button("1.png 다시 시도"));
    await nth(1);
  });

  it("취소하거나 응답을 잃었지만 저장됐으면 완료로 바꾸고 계속한다", async () => {
    const { server, nth } = await open(EDIT, { screenshots: [stored("screenshot", "old")] });
    await pick("screenshot", makeFile("1.png"), makeFile("2.png"));
    const first = await nth(0);
    server.program = {
      ...server.program,
      screenshots: [stored("screenshot", "old"), stored("screenshot", "s1")],
    };
    await act(async () => first.disconnect());
    expect(await screen.findByText("올렸습니다.")).toBeInTheDocument();
    expect(nameOf(await nth(1)).get("filename")).toBe("2.png");
    expect(screen.getByText("스크린샷 2")).toBeInTheDocument();
  });

  it("저장됐는지 확인하지 못했으면 다시 올리기 전에 확인한다", async () => {
    const { server, uploads, nth } = await open(EDIT);
    await pick("installer", makeFile("1.zip", 5 * MB));
    const first = await nth(0);
    server.offline = true;
    await act(async () => first.disconnect());
    await userEvent.click(
      await screen.findByRole("button", { name: "1.zip 다시 시도" }, { timeout: 3000 }),
    );
    // 확인도 실패하면 다시 올린다. 이번에도 끊긴다.
    const second = await nth(1);
    await act(async () => second.disconnect());
    await screen.findByRole("button", { name: "1.zip 다시 시도" });

    server.offline = false;
    server.program = {
      ...server.program,
      installers: [stored("installer", "f1", "1.zip", 5 * MB)],
    };
    await userEvent.click(button("1.zip 다시 시도"));
    expect(await screen.findByText("올렸습니다.")).toBeInTheDocument();
    expect(uploads).toHaveLength(2);
  });

  it("다른 탭에서 회원이 바뀌었으면 올리지 않는다", async () => {
    const { server, uploads } = await open(EDIT);
    server.me = { ...member, id: "other", name: "다른 회원" };
    server.program = { ...server.program, can_edit: false, is_owner: false };
    await pick("icon", makeFile("icon.png"));
    await heading("이 페이지를 볼 권한이 없습니다");
    expect(uploads).toEqual([]);
  });

  it("올리는 중에 저장하면 머물고, 이어서 고친 내용은 새 기준으로 저장한다", async () => {
    const { server, calls, nth, succeed, router } = await open(EDIT);
    await pick("icon", makeFile("icon.png"));
    await nth(0);
    await userEvent.type(field("버전"), "1");
    server.program = {
      ...server.program,
      version: "1.2.01",
      updated_at: "2026-12-25T11:00:00.000Z",
    };
    await userEvent.click(button("저장"));

    const notice = await screen.findByText(
      "저장했습니다. 파일을 올리는 동안 이 화면에 머뭅니다.",
    );
    expect(notice).toHaveFocus();
    expect(router.state.location.pathname).toBe(EDIT);
    expect(field("버전")).toHaveValue("1.2.01");
    await userEvent.click(button("저장"));
    expect(screen.getByText("바뀐 내용이 없습니다.")).toBeInTheDocument();

    await succeed(0, stored("icon", "i1"));
    await userEvent.type(field("버전"), "2");
    await userEvent.click(button("저장"));
    await heading("MyTool");
    const patches = calls.filter(([, init]) => init?.method === "PATCH");
    expect(JSON.parse(String(patches[1]![1]!.body))).toEqual({
      version: "1.2.012",
      expected_updated_at: "2026-12-25T11:00:00.000Z",
    });
  });

  it("저장된 종류가 웹사이트면 종류를 저장한 뒤에 설치 파일을 받는다", async () => {
    await open(EDIT, { type: "website", website_url: "https://example.com" });
    expect(screen.queryByRole("heading", { name: "설치 파일" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("radio", { name: "앱" }));
    expect(
      screen.getByText("종류를 저장한 뒤 설치 파일을 올릴 수 있습니다."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "설치 파일 추가" })).not.toBeInTheDocument();
  });

  it("남의 프로그램이면 저장 공간을 보여 주지 않고 용량도 검사하지 않는다", async () => {
    const admin: Me = {
      ...member,
      role: "admin",
      storage: { ...member.storage, quota_bytes: 0 },
    };
    const { nth } = await open(EDIT, { is_owner: false }, admin);
    expect(screen.queryByText("저장 공간")).not.toBeInTheDocument();
    await pick("installer", makeFile("a.zip"));
    await nth(0);
  });
});

describe("파일 삭제", () => {
  const files = {
    screenshots: [stored("screenshot", "s1"), stored("screenshot", "s2")],
    installers: [stored("installer", "f1", "mytool.zip", 10 * MB)],
  };

  it("확인한 뒤 지우고 알리며 묶음 제목으로 초점을 옮긴다", async () => {
    const { server, calls } = await open(EDIT, files);
    await userEvent.click(button("스크린샷 2 삭제"));
    const dialog = screen.getByRole("dialog", { name: "2번째 스크린샷을 삭제할까요?" });
    expect(dialog).toHaveAccessibleDescription("바로 지워지며 되돌릴 수 없습니다.");
    await userEvent.keyboard("{Escape}");
    expect(button("스크린샷 2 삭제")).toHaveFocus();
    expect(calls.filter(([, init]) => init?.method !== "GET")).toEqual([]);

    await userEvent.click(button("스크린샷 2 삭제"));
    server.program = { ...server.program, screenshots: [files.screenshots[0]!] };
    stubDelete("s2", () => new Response(null, { status: 204 }));
    await userEvent.click(button("파일 삭제"));
    expect(await screen.findByText("파일을 삭제했습니다.")).toHaveAttribute("role", "status");
    expect(screen.queryByText("스크린샷 2")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "스크린샷" })).toHaveFocus();
  });

  it("이미 지워졌으면 목록에서 빼고, 거절되면 이유를 보여 준다", async () => {
    const { server } = await open(EDIT, files);
    stubDelete("s1", () => errorResponse(403, "FORBIDDEN"));
    await userEvent.click(button("스크린샷 1 삭제"));
    await userEvent.click(button("파일 삭제"));
    expect(await screen.findByRole("alert")).toHaveTextContent("FORBIDDEN 문구");

    stubDelete("s1", () => errorResponse(404, "NOT_FOUND"));
    server.program = { ...server.program, screenshots: [files.screenshots[1]!] };
    await userEvent.click(button("파일 삭제"));
    expect(await screen.findByText("이미 삭제된 파일입니다.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("응답을 잃으면 다시 확인해 남아 있을 때만 오류를 보여 준다", async () => {
    const { server } = await open(EDIT, files);
    stubDelete("f1", () => Promise.reject(new TypeError("Failed to fetch")));
    await userEvent.click(button("mytool.zip 삭제"));
    expect(
      screen.getByRole("dialog", { name: "mytool.zip 파일을 삭제할까요?" }),
    ).toBeInTheDocument();
    await userEvent.click(button("파일 삭제"));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    server.program = { ...server.program, installers: [] };
    await userEvent.click(button("파일 삭제"));
    expect(await screen.findByText("이미 삭제된 파일입니다.")).toBeInTheDocument();
  });

  it("설치 파일이 있으면 웹사이트로 저장하지 않고, 지우면 풀린다", async () => {
    const { server, calls } = await open(EDIT, { ...files, screenshots: [] });
    await userEvent.click(screen.getByRole("radio", { name: "웹사이트" }));
    const error = "오류: 이전 버전을 포함해 설치 파일을 먼저 삭제해 주세요.";
    expect(screen.getByText(error)).toBeInTheDocument();
    await userEvent.type(field("접속 주소 필수"), "https://example.com");
    await userEvent.click(button("저장"));
    await waitFor(() =>
      expect(screen.getByRole("radio", { name: "웹사이트" })).toHaveFocus(),
    );
    expect(calls.filter(([, init]) => init?.method !== "GET")).toEqual([]);

    const links = screen.getAllByRole("link", { name: "파일 관리로 이동" });
    expect(links).toHaveLength(2);
    await userEvent.click(links[1]!);
    expect(screen.getByRole("heading", { name: "파일" })).toHaveFocus();

    stubDelete("f1", () => new Response(null, { status: 204 }));
    server.program = { ...server.program, installers: [] };
    await userEvent.click(button("mytool.zip 삭제"));
    await userEvent.click(button("파일 삭제"));
    await screen.findByText("파일을 삭제했습니다.");
    expect(screen.queryByText(error)).not.toBeInTheDocument();
  });

  /** `open`이 정한 답에 삭제의 답을 더한다. */
  function stubDelete(id: string, answer: () => Response | Promise<Response>) {
    const previous = globalThis.fetch;
    globalThis.fetch = async (path, init) =>
      path === `/api/files/${id}` ? answer() : previous(path, init);
  }
});

describe("저장 공간", () => {
  const show = (used_bytes: number, quota_bytes = 100 * MB) =>
    open(EDIT, {}, { ...member, storage: { ...member.storage, used_bytes, quota_bytes } });

  it("쓴 용량과 남은 용량을 글자로 보여 준다", async () => {
    await show(640 * MB, 2048 * MB);
    expect(screen.getByText("640MB / 2GB 사용")).toBeInTheDocument();
    expect(
      screen.getByText("남은 공간 1.4GB. 올린 이미지와 설치 파일의 합계입니다."),
    ).toBeInTheDocument();
  });

  it("90%부터 거의 찼다고 알린다", async () => {
    await show(90 * MB);
    expect(screen.getByText(/^저장 공간이 거의 찼습니다\. 남은 공간 10MB\./)).toBeInTheDocument();
  });

  it.each([100, 130])("한도 100MB에서 %dMB를 쓰면 가득 찼다고 알린다", async (used) => {
    await show(used * MB);
    expect(
      screen.getByText(
        "저장 공간이 가득 찼습니다. 쓰지 않는 파일을 지워야 새로 올릴 수 있습니다.",
      ),
    ).toBeInTheDocument();
  });
});

it("올리는 중이면 탭을 닫을 때도 묻는다", async () => {
  const { nth, succeed } = await open(EDIT);
  const closes = () => fireEvent(window, new Event("beforeunload", { cancelable: true }));
  expect(closes()).toBe(true);
  await pick("icon", makeFile("icon.png"));
  await nth(0);
  expect(closes()).toBe(false);
  await succeed(0, stored("icon", "i1"));
  expect(closes()).toBe(true);
});
