import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { ImportDraft } from "../features/imports/import-job";
import type { Program, ProgramFile } from "../features/programs/program";
import type { ProgramVersion } from "../features/versions/versions";
import {
  errorResponse,
  member,
  preloadPages,
  program,
  renderApp,
  stubApi,
  stubUploads,
} from "../test-utils";

beforeAll(() => preloadPages());

const DETAIL = `/programs/${program.id}`;
const NEW = `${DETAIL}/versions/new`;
const EDIT = `${DETAIL}/edit`;
const REIMPORT = `${DETAIL}/reimport`;
const GET = `GET /api${DETAIL}`;
const POST = `POST /api${DETAIL}/versions`;
const list = (page = 1, size = 5) => `GET /api${DETAIL}/versions?page=${page}&size=${size}`;
const patchOf = (id: string) => `PATCH /api${DETAIL}/versions/${id}`;
const MB = 1024 ** 2;
const LEAVE = "저장하지 않고 나갈까요?";
const WARNING =
  "회원이 올린 파일이며 악성 코드 검사를 하지 않습니다. 등록자를 확인하고 받아 주세요.";

const installer = (id: string, name = `${id}.exe`): ProgramFile => ({
  id,
  kind: "installer",
  original_name: name,
  size: MB,
  sha256: "0".repeat(64),
  created_at: "2026-12-03T10:00:00.000Z",
});
const version = (id: string, overrides: Partial<ProgramVersion> = {}): ProgramVersion => ({
  id,
  version: id,
  notes: "",
  is_current: false,
  released_at: "2026-12-03T10:00:00.000Z",
  files: [],
  files_removed: false,
  ...overrides,
});
const current = version("1.3.0", {
  is_current: true,
  notes: "# 바뀐 점\n- 폴더 이름",
  files: [installer("c1")],
});
const previous = version("1.2.0", { notes: "이전 글", files: [installer("p1", "setup.exe")] });
const released: Partial<Program> = {
  version: "1.3.0",
  version_count: 2,
  previous_installer_count: 1,
  installers: [installer("c1")],
};

type Answers = Parameters<typeof stubApi>[0];
const pageOf = (items: ProgramVersion[], total = items.length, page = 1) => () =>
  Response.json({ items, total, page, size: 5 });
const offline = () => Promise.reject<Response>(new TypeError("Failed to fetch"));
const answer = (overrides: Partial<Program> = {}) => () =>
  Response.json({ ...program, ...overrides });

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const field = (name: string) => screen.getByRole("textbox", { name });
const heading = (name: string) => screen.findByRole("heading", { level: 1, name });
const panel = () => within(screen.getByRole("region", { name: "변경 이력" }));
type Calls = ReturnType<typeof stubApi>["calls"];
const bodies = (calls: Calls, method: string) =>
  calls
    .filter(([, init]) => init?.method === method)
    .map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);

function start(path: string, overrides: Partial<Program> = {}, answers: Answers = {}) {
  const stub = stubApi({
    "GET /api/me": [() => Response.json(member)],
    [GET]: [answer(overrides)],
    [list()]: [pageOf([current, previous])],
    ...answers,
  });
  return { ...stub, ...renderApp(path) };
}
async function openDetail(overrides: Partial<Program> = released, answers: Answers = {}) {
  const app = start(DETAIL, overrides, answers);
  await heading("MyTool");
  return app;
}
const expand = async (name = /^1\.2\.0/) => {
  await userEvent.click(await screen.findByRole("button", { name }));
};

describe("변경 이력", () => {
  it("지금 버전은 펼치고 이전 버전은 접어 둔다. 누르면 경고와 파일이 나온다", async () => {
    await openDetail({ ...released, can_edit: false });
    expect(await panel().findByRole("heading", { level: 4, name: "바뀐 점" })).toBeInTheDocument();
    expect(panel().getByRole("heading", { level: 3, name: "1.3.0 지금 버전" })).toBeInTheDocument();
    expect(panel().getByText("설치 파일 1개는 위의 '받기'에 있습니다.")).toBeInTheDocument();
    const toggle = panel().getByRole("button", { name: "1.2.0 2026년 12월 3일 · 설치 파일 1개" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("이전 글")).not.toBeInTheDocument();

    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(panel().getByText("이전 글")).toBeInTheDocument();
    expect(panel().getByText(WARNING)).toBeInTheDocument();
    expect(panel().getByRole("link", { name: "1.2.0 setup.exe 다운로드" })).toHaveAttribute(
      "href",
      "/api/files/p1",
    );
    // 볼 수만 있는 회원
    for (const name of [/고치기/, /삭제/]) {
      expect(panel().queryByRole("button", { name })).not.toBeInTheDocument();
    }
    expect(panel().queryByRole("link", { name: "새 버전" })).not.toBeInTheDocument();
  });

  it("이름, 날짜, 글, 파일이 없는 버전을 말로 알린다", async () => {
    const items = [
      current,
      version("a", { version: null, released_at: null, files_removed: true }),
      version("b", { notes: "<br>" }),
    ];
    await openDetail(released, { [list()]: [pageOf(items)] });
    await expand(/^이름 없는 버전 날짜 기록 없음$/);
    expect(panel().getByText("변경 내용을 적지 않았습니다.")).toBeInTheDocument();
    expect(
      panel().getByText("오래된 버전이라 설치 파일을 지웠습니다."),
    ).toBeInTheDocument();
    await expand(/^b /);
    expect(panel().getByText("설치 파일이 없습니다.")).toBeInTheDocument();
  });

  it("기록이 없으면 고칠 수 있는 사람에게만 만들기를 권하고 이력을 부르지 않는다", async () => {
    const { calls } = await openDetail({});
    expect(
      panel().getByText(/^아직 기록한 버전이 없습니다\. 새 버전을 만들면 지금 설치 파일은/),
    ).toBeInTheDocument();
    expect(panel().getByRole("link", { name: "새 버전" })).toHaveAttribute("href", NEW);
    expect(calls.some(([path]) => path.includes("/versions"))).toBe(false);
  });

  it("더 보기는 겹친 것을 거르고 새로 나온 첫 버전으로 초점을 옮긴다", async () => {
    const older = [version("1.1.0"), version("1.0.0")];
    await openDetail(released, {
      [list()]: [pageOf([current, previous], 7)],
      [list(2)]: [() => errorResponse(400, "BAD"), pageOf([previous, ...older], 7, 2)],
    });
    await userEvent.click(await screen.findByRole("button", { name: "이전 버전 더 보기" }));
    expect(await panel().findByRole("alert")).toHaveTextContent("BAD 문구");
    expect(button(/^1\.2\.0/)).toBeInTheDocument();
    const retry = button("다시 시도");
    expect(retry).toHaveFocus();
    await userEvent.click(retry);
    await waitFor(() => expect(button(/^1\.1\.0/)).toHaveFocus());
    expect(panel().getAllByRole("listitem").filter((li) => li.querySelector("h3"))).toHaveLength(4);
    expect(screen.queryByRole("button", { name: "이전 버전 더 보기" })).not.toBeInTheDocument();
  });

  it("불러오지 못해도 새 버전은 쓸 수 있고 다시 시도한다", async () => {
    await openDetail(released, {
      [list()]: [() => errorResponse(400, "BAD"), pageOf([current, previous])],
    });
    await userEvent.click(await panel().findByRole("button", { name: "다시 시도" }));
    expect(panel().getByRole("link", { name: "새 버전" })).toBeInTheDocument();
    expect(await panel().findByText("1.2.0")).toBeInTheDocument();
  });

  it("이력이 404면 상세를 다시 불러 볼 수 없는 화면으로 바꾼다", async () => {
    start(DETAIL, released, {
      [GET]: [answer(released), () => errorResponse(404, "NOT_FOUND")],
      [list()]: [() => errorResponse(404, "NOT_FOUND")],
    });
    expect(await heading("페이지를 찾을 수 없습니다")).toBeInTheDocument();
  });

  it("받기와 프로그램 정보의 링크는 주소를 바꾸지 않고 패널 제목으로 간다", async () => {
    const { router } = await openDetail({ ...released, installers: [] });
    const title = screen.getByRole("heading", { level: 2, name: "변경 이력" });
    expect(
      screen.getByText(
        "지금 버전에는 올린 설치 파일이 없습니다. 이전 버전의 설치 파일이 1개 있습니다.",
      ),
    ).toBeInTheDocument();
    for (const name of ["변경 이력에서 보기", "변경 이력"]) {
      await userEvent.click(screen.getByRole("link", { name }));
      expect(title).toHaveFocus();
      act(() => title.blur());
    }
    expect(router.state.location.hash).toBe("");
  });
});

describe("버전 고치기", () => {
  const edit = async (name = "1.2.0") => {
    if (name !== "1.3.0") await expand();
    await userEvent.click(await screen.findByRole("button", { name: `${name} 고치기` }));
  };

  it("바뀐 항목만 보내고 응답으로 바꾼 뒤 그 버전의 버튼으로 돌아간다", async () => {
    const changed = { ...previous, notes: "고친 글" };
    const { calls, counts } = await openDetail(released, {
      [patchOf("1.2.0")]: [() => Response.json(changed)],
    });
    await edit();
    expect(field("버전 필수")).toHaveFocus();
    await userEvent.clear(field("변경 내용"));
    await userEvent.type(field("변경 내용"), " 고친 글 ");
    const before = counts[GET];
    await userEvent.click(button("저장"));
    expect(await screen.findByText("저장했습니다.")).toBeInTheDocument();
    expect(panel().getByText("고친 글")).toBeInTheDocument();
    expect(button("1.2.0 고치기")).toHaveFocus();
    expect(bodies(calls, "PATCH")).toEqual([{ notes: "고친 글" }]);
    expect(counts[GET]).toBe(before);
  });

  it("지금 버전의 이름을 고치면 상세를 다시 부른다", async () => {
    await openDetail(released, {
      [GET]: [answer(released), answer({ ...released, version: "1.3.1" })],
      [patchOf("1.3.0")]: [() => Response.json({ ...current, version: "1.3.1" })],
    });
    await edit("1.3.0");
    expect(field("버전 필수")).toHaveAccessibleDescription(
      "이름을 고쳐도 새 버전이 생기지 않습니다.",
    );
    await userEvent.type(field("버전 필수"), "{Backspace}1");
    await userEvent.click(button("저장"));
    // 머리, 이력, 프로그램 정보
    await waitFor(() => expect(screen.getAllByText("1.3.1")).toHaveLength(3));
  });

  it("바뀐 것이 없으면 보내지 않고 닫고, 비운 이름과 겹친 이름은 입력란에 알린다", async () => {
    const { calls } = await openDetail(released, {
      [patchOf("1.2.0")]: [
        () => errorResponse(422, "VALIDATION_ERROR", { version: "이미 있는 버전입니다." }),
      ],
    });
    await edit();
    await userEvent.click(button("저장"));
    expect(screen.queryByRole("button", { name: "저장" })).not.toBeInTheDocument();
    expect(bodies(calls, "PATCH")).toEqual([]);

    await userEvent.click(button("1.2.0 고치기"));
    await userEvent.clear(field("버전 필수"));
    await userEvent.click(button("저장"));
    expect(await screen.findByText("오류: 버전을 입력해 주세요.")).toBeInTheDocument();
    await userEvent.type(field("버전 필수"), "1.3.0");
    await userEvent.click(button("저장"));
    expect(await screen.findByText("오류: 이미 있는 버전입니다.")).toBeInTheDocument();
    expect(field("버전 필수")).toHaveFocus();
  });

  it("이름 없는 버전은 이름을 비운 채 변경 내용만 고칠 수 있다", async () => {
    const unnamed = version("a", { version: null });
    const { calls } = await openDetail(released, {
      [list()]: [pageOf([current, unnamed])],
      [patchOf("a")]: [() => Response.json({ ...unnamed, notes: "글" })],
    });
    await expand(/^이름 없는 버전/);
    await userEvent.click(button("이름 없는 버전 고치기"));
    await userEvent.type(field("변경 내용"), "글");
    await userEvent.click(button("저장"));
    await screen.findByText("저장했습니다.");
    expect(bodies(calls, "PATCH")).toEqual([{ notes: "글" }]);
  });

  it("없어졌으면 닫지 않고 입력을 남긴다", async () => {
    await openDetail(released, {
      [patchOf("1.2.0")]: [() => errorResponse(404, "NOT_FOUND")],
    });
    await edit();
    await userEvent.type(field("변경 내용"), "!");
    await userEvent.click(button("저장"));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("삭제되었거나 볼 수 없는 버전입니다.");
    expect(alert).toHaveFocus();
    expect(field("변경 내용")).toHaveValue("이전 글!");
  });

  it("답을 잃은 뒤 처음 값으로 되돌려도 보냈던 항목을 다시 보낸다", async () => {
    const { calls } = await openDetail(released, {
      [patchOf("1.2.0")]: [offline, () => Response.json(previous)],
    });
    await edit();
    await userEvent.type(field("변경 내용"), "!");
    await userEvent.click(button("저장"));
    await screen.findByRole("alert");
    await userEvent.type(field("변경 내용"), "{Backspace}");
    await userEvent.click(button("저장"));
    await screen.findByText("저장했습니다.");
    expect(bodies(calls, "PATCH")).toEqual([{ notes: "이전 글!" }, { notes: "이전 글" }]);
  });

  it("고친 채로 취소하거나 다른 버전을 열거나 화면을 떠나면 묻는다", async () => {
    const { router } = await openDetail();
    await edit();
    await userEvent.type(field("변경 내용"), "!");
    await userEvent.click(button("취소"));
    expect(screen.getByRole("dialog", { name: LEAVE })).toBeInTheDocument();
    await userEvent.click(button("계속 작성"));
    await userEvent.click(panel().getByRole("link", { name: "새 버전" }));
    expect(await screen.findByRole("dialog", { name: LEAVE })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(DETAIL);
    await userEvent.click(button("계속 작성"));
    await userEvent.click(button("1.3.0 고치기"));
    await userEvent.click(button("나가기"));
    expect(field("변경 내용")).toHaveValue(current.notes);
    expect(field("버전 필수")).toHaveFocus();
  });

  it("열린 동안에는 창에 돌아와도 상세와 이력을 다시 부르지 않는다", async () => {
    const { counts } = await openDetail();
    await edit();
    const before = [counts[GET], counts[list()]];
    act(() => void window.dispatchEvent(new Event("visibilitychange")));
    await act(async () => {});
    expect([counts[GET], counts[list()]]).toEqual(before);
  });

  it("관리자가 의견과 버전을 함께 쓰면 둘 다 묻고, 로그인이 끝나면 둘 다 되살린다", async () => {
    const warn = vi.spyOn(console, "warn");
    let signedIn = true;
    const admin = { ...member, role: "admin" };
    await openDetail(
      { ...released, is_owner: false },
      {
        "GET /api/me": [
          () => (signedIn ? Response.json(admin) : errorResponse(401, "UNAUTHENTICATED")),
        ],
        "POST /api/auth/login": [
          () => {
            signedIn = true;
            return Response.json(admin);
          },
        ],
      },
    );
    await userEvent.click(button("의견 남기기"));
    await userEvent.type(field("내용 필수"), "의견");
    await edit();
    await userEvent.click(panel().getByRole("link", { name: "새 버전" }));
    expect(
      await screen.findByRole("dialog", { name: "보내지 않고 나갈까요?" }),
    ).toBeInTheDocument();
    await userEvent.click(button("계속 작성"));
    await userEvent.type(field("변경 내용"), "!");
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();

    signedIn = false;
    await userEvent.click(button("저장"));
    await heading("로그인");
    await userEvent.type(screen.getByLabelText(/^이메일/), "user@example.com");
    await userEvent.type(screen.getByLabelText("비밀번호"), "password-1234");
    await userEvent.click(button("로그인"));
    await heading("MyTool");
    expect(await screen.findByRole("textbox", { name: "내용 필수" })).toHaveValue("의견");
    expect(field("변경 내용")).toHaveValue("이전 글!");
  });
});

describe("이전 버전의 파일 삭제", () => {
  const removed = { ...previous, files: [] };
  async function remove(answers: Answers) {
    const app = await openDetail(released, {
      [list()]: [pageOf([current, previous]), pageOf([current, removed])],
      ...answers,
    });
    await expand();
    await userEvent.click(button("1.2.0 setup.exe 삭제"));
    const dialog = screen.getByRole("dialog", { name: "1.2.0의 setup.exe 파일을 삭제할까요?" });
    expect(dialog).toHaveTextContent(
      "바로 지워지며 되돌릴 수 없습니다. 변경 내용은 남습니다.",
    );
    return app;
  }

  it("지우면 이력, 상세, 회원 정보를 다시 부르고 제목 버튼으로 간다", async () => {
    const { counts } = await remove({
      "DELETE /api/files/p1": [() => new Response(null, { status: 204 })],
    });
    const before = [counts[GET]!, counts[list()]!];
    const me = counts["GET /api/me"]!;
    await userEvent.click(button("파일 삭제"));
    expect(await screen.findByText("파일을 삭제했습니다.")).toBeInTheDocument();
    expect(button(/^1\.2\.0 2026/)).toHaveFocus();
    expect(panel().getByText("설치 파일이 없습니다.")).toBeInTheDocument();
    await waitFor(() =>
      expect([counts[GET], counts[list()]]).toEqual([before[0]! + 1, before[1]! + 1]),
    );
    // 보내기 전의 확인과, 용량을 다시 부르는 것
    await waitFor(() => expect(counts["GET /api/me"]).toBe(me + 2));
  });

  it.each([
    ["404", () => errorResponse(404, "NOT_FOUND")],
    ["답을 잃었지만 지워짐", offline],
  ])("이미 없으면 그렇게 알린다: %s", async (_, reply) => {
    await remove({ "DELETE /api/files/p1": [reply] });
    await userEvent.click(button("파일 삭제"));
    expect(await screen.findByText("이미 삭제된 파일입니다.")).toBeInTheDocument();
  });
});

describe("새 버전", () => {
  const removal = { id: "old", version: "1.0.0", file_count: 2, size: 2 * MB };
  const INFO = "지금 버전 1.3.0의 설치 파일 1개는 이전 버전으로 보관됩니다.";
  const made = { ...program, ...released, version: "1.4.0", installers: [], version_count: 3 };
  const create = () => Response.json(made, { status: 201 });
  const latestOf = (item: ProgramVersion) => ({ [list(1, 1)]: [pageOf([item])] });

  async function openNew(overrides: Partial<Program> = released, answers: Answers = {}) {
    const app = start(NEW, overrides, answers);
    await heading("새 버전");
    return app;
  }
  const name = (text: string) => userEvent.type(field("버전 필수"), text);
  async function pick(...sizes: number[]) {
    const files = sizes.map((size, index) => {
      const file = new File(["x"], `new${index}.exe`);
      Object.defineProperty(file, "size", { value: size });
      return file;
    });
    const input = document.querySelector<HTMLInputElement>("input[data-kind=installer]")!;
    await userEvent.upload(input, files);
  }

  it("지금 파일이 어떻게 되는지 알리고, 만들면 상세로 간다", async () => {
    const { calls, router } = await openNew(released, { [POST]: [create] });
    expect(screen.getByText(INFO)).toBeInTheDocument();
    expect(screen.queryByText(/지워집니다/)).not.toBeInTheDocument();
    expect(field("변경 내용")).toHaveAccessibleDescription(/볼 수 있는 사람\(비공개\)이 이전 버전/);
    await userEvent.click(button("새 버전 만들기"));
    expect(await screen.findByText("오류: 버전을 입력해 주세요.")).toBeInTheDocument();
    expect(field("버전 필수")).toHaveFocus();
    await name(" 1.4.0 ");
    await userEvent.type(field("변경 내용"), "- 새 기능");
    await userEvent.click(button("새 버전 만들기"));
    expect(await screen.findByText("1.4.0 버전을 만들었습니다.")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(DETAIL);
    expect(bodies(calls, "POST")).toEqual([
      { version: "1.4.0", notes: "- 새 기능", expected_updated_at: program.updated_at },
    ]);
  });

  it("지워질 파일이 있으면 알리고, 취소에 초점을 둔 확인 뒤에만 보낸다", async () => {
    const { calls } = await openNew(
      { ...released, next_removed_version: removal },
      { [POST]: [create] },
    );
    expect(
      screen.getByText(/^만들면 1\.0\.0의 설치 파일 2개\(2MB\)가 지워집니다\./),
    ).toBeInTheDocument();
    expect(screen.getByText("만들면 2MB가 비워집니다.")).toBeInTheDocument();
    await name("1.4.0");
    await userEvent.click(button("새 버전 만들기"));
    const dialog = await screen.findByRole("dialog", {
      name: "이전 파일을 지우고 새 버전을 만들까요?",
    });
    expect(dialog).toHaveTextContent("1.0.0의 설치 파일 2개(2MB)가 지워지며 되돌릴 수 없습니다.");
    const cancel = within(dialog).getByRole("button", { name: "취소" });
    expect(cancel).toHaveFocus();
    await userEvent.click(cancel);
    expect(bodies(calls, "POST")).toEqual([]);
    expect(button("새 버전 만들기")).toHaveFocus();
    await userEvent.click(button("새 버전 만들기"));
    await userEvent.click(await screen.findByRole("button", { name: "지우고 만들기" }));
    expect(await screen.findByText("1.4.0 버전을 만들었습니다.")).toBeInTheDocument();
  });

  it("기록이 없고 이름이 지금과 같으면 첫 기록이라고 알린다", async () => {
    await openNew(
      { ...released, version_count: 0, previous_installer_count: 0 },
      { [POST]: [() => Response.json({ ...made, version_count: 1 }, { status: 201 })] },
    );
    await name("1.3.");
    expect(screen.getByText(INFO)).toBeInTheDocument();
    await name("0");
    expect(screen.queryByText(INFO)).not.toBeInTheDocument();
    expect(
      screen.getByText(
        "지금 버전 1.3.0의 변경 내용으로 기록합니다. 설치 파일은 지금 버전에 그대로 남습니다.",
      ).parentElement,
    ).toHaveAttribute("role", "status");
    await userEvent.click(button("변경 내용 기록"));
    expect(await screen.findByText("변경 내용을 기록했습니다.")).toBeInTheDocument();
  });

  it("서버가 전각 이름을 지금 버전으로 보면 결과를 첫 기록으로 알린다", async () => {
    await openNew(
      { ...released, version_count: 0, previous_installer_count: 0 },
      { [POST]: [() => Response.json({ ...made, version_count: 1 }, { status: 201 })] },
    );
    await name("１.３.０");
    await userEvent.click(button("새 버전 만들기"));
    expect(await screen.findByText("변경 내용을 기록했습니다.")).toBeInTheDocument();
  });

  it("비워질 만큼 더 받고, 만든 뒤 올리다 실패하면 그 파일만 다시 올린다", async () => {
    const uploads = stubUploads();
    const { calls } = await openNew(
      { ...released, next_removed_version: removal },
      {
        "GET /api/me": [
          () =>
            Response.json({
              ...member,
              storage: { ...member.storage, used_bytes: 9 * MB, quota_bytes: 10 * MB },
            }),
        ],
        [POST]: [create],
      },
    );
    await pick(2 * MB, MB, MB);
    // 남은 1MB에 비워질 2MB를 더한 만큼만 받는다.
    expect(screen.getAllByText(/^오류: 저장 공간이 부족합니다/)).toHaveLength(1);
    await name("1.4.0");
    await userEvent.click(button("새 버전 만들기"));
    await userEvent.click(await screen.findByRole("button", { name: "지우고 만들기" }));
    expect(await heading("새 버전을 만들었습니다")).toHaveFocus();
    await waitFor(() => expect(uploads).toHaveLength(1));
    await act(async () => uploads[0]!.answer(201, installer("n0")));
    await waitFor(() => expect(uploads).toHaveLength(2));
    await act(async () => uploads[1]!.answer(413, { error: { code: "QUOTA_EXCEEDED", message: "가득", fields: {}, request_id: "r" } }));
    expect(
      await screen.findByText(
        "파일 1개를 올리지 못했습니다. 1.4.0 버전은 만들어졌습니다.",
      ),
    ).toBeInTheDocument();
    await userEvent.click(button("new1.exe 다시 시도"));
    await waitFor(() => expect(uploads).toHaveLength(3));
    await act(async () => uploads[2]!.answer(201, installer("n1")));
    expect(
      await screen.findByText("1.4.0 버전을 만들고 파일 2개를 올렸습니다."),
    ).toBeInTheDocument();
    expect(bodies(calls, "POST")).toHaveLength(1);
  });

  it.each([
    ["충돌", () => errorResponse(409, "EDIT_CONFLICT")],
    ["답을 잃음", offline],
  ])("이미 만들어졌으면 성공으로 본다: %s", async (_, reply) => {
    const { calls } = await openNew(released, {
      [GET]: [answer(released), () => Response.json(made)],
      [POST]: [reply],
      ...latestOf(version("1.4.0", { is_current: true, notes: "글" })),
    });
    await name("1.4.0");
    await userEvent.type(field("변경 내용"), "글");
    await userEvent.click(button("새 버전 만들기"));
    expect(await screen.findByText("1.4.0 버전을 만들었습니다.")).toBeInTheDocument();
    expect(bodies(calls, "POST")).toHaveLength(1);
  });

  it.each([
    ["충돌", () => errorResponse(409, "EDIT_CONFLICT")],
    ["답을 잃음", offline],
  ])("첫 기록이 이미 남았으면 성공으로 본다: %s", async (_, reply) => {
    const unrecorded = { ...released, version_count: 0, previous_installer_count: 0 };
    const { calls } = await openNew(unrecorded, {
      [GET]: [answer(unrecorded), answer({ ...unrecorded, version_count: 1 })],
      [POST]: [reply],
      ...latestOf(version("1.3.0", { is_current: true, notes: "글", released_at: null })),
    });
    await name("1.3.0");
    await userEvent.type(field("변경 내용"), "글");
    await userEvent.click(button("변경 내용 기록"));
    expect(await screen.findByText("변경 내용을 기록했습니다.")).toBeInTheDocument();
    expect(bodies(calls, "POST")).toHaveLength(1);
  });

  it.each([
    [
      "충돌",
      () => errorResponse(409, "EDIT_CONFLICT"),
      "그사이 프로그램이 바뀌었습니다. 아래 안내를 확인한 뒤 다시 눌러 주세요.",
    ],
    ["답을 잃음", offline, /연결/],
  ])(
    "지금 버전의 이름만 같은 이름으로 고쳐졌으면 만든 것으로 보지 않고 파일도 올리지 않는다: %s",
    async (_, reply, text) => {
      const uploads = stubUploads();
      await openNew(released, {
        [GET]: [answer(released), answer({ ...released, version: "1.4.0" })],
        [POST]: [reply],
        ...latestOf(version("1.4.0", { is_current: true })),
      });
      await pick(MB);
      await name("1.4.0");
      await userEvent.click(button("새 버전 만들기"));
      expect(await screen.findByRole("alert")).toHaveTextContent(text);
      expect(field("버전 필수")).toHaveValue("1.4.0");
      expect(uploads).toHaveLength(0);
    },
  );

  it("다른 수정과 충돌하면 안내를 새로 바꾸고 다시 누르기를 기다린다", async () => {
    const later = "2026-12-31T00:00:00.000Z";
    const { calls } = await openNew(released, {
      [GET]: [
        answer(released),
        answer({ ...released, updated_at: later, next_removed_version: removal }),
      ],
      [POST]: [() => errorResponse(409, "EDIT_CONFLICT"), create],
      ...latestOf(current),
    });
    await name("1.4.0");
    await userEvent.click(button("새 버전 만들기"));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "그사이 프로그램이 바뀌었습니다. 아래 안내를 확인한 뒤 다시 눌러 주세요.",
    );
    expect(alert).toHaveFocus();
    expect(screen.getByText(/^만들면 1\.0\.0의 설치 파일/)).toBeInTheDocument();
    expect(field("버전 필수")).toHaveValue("1.4.0");
    expect(bodies(calls, "POST")).toHaveLength(1);
    await userEvent.click(button("새 버전 만들기"));
    await userEvent.click(await screen.findByRole("button", { name: "지우고 만들기" }));
    await screen.findByText("1.4.0 버전을 만들었습니다.");
    expect(bodies(calls, "POST")[1]).toMatchObject({ expected_updated_at: later });
  });

  it.each([
    ["겹친 이름", 422, "VALIDATION_ERROR", { version: "이미 있는 버전입니다." }, "오류: 이미 있는 버전입니다."],
    ["없어짐", 404, "NOT_FOUND", {}, "삭제되었거나 볼 수 없는 프로그램입니다."],
  ])("거절되면 입력을 남긴다: %s", async (_, status, code, fields, text) => {
    await openNew(released, { [POST]: [() => errorResponse(status, code, fields)] });
    await name("1.2.0");
    await userEvent.click(button("새 버전 만들기"));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(field("버전 필수")).toHaveValue("1.2.0");
  });

  it("웹사이트는 파일을 받지 않는다", async () => {
    await openNew({ type: "website", website_url: "https://example.com" });
    expect(screen.getByText("웹사이트는 변경 내용만 남습니다.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "설치 파일 추가" })).not.toBeInTheDocument();
  });

  it("소유자가 아닌 관리자에게는 용량을 보이거나 미리 검사하지 않는다", async () => {
    const me = { ...member, storage: { ...member.storage, quota_bytes: 0 } };
    await openNew(
      { ...released, is_owner: false },
      { "GET /api/me": [() => Response.json(me)] },
    );
    await pick(MB);
    expect(screen.queryByText("저장 공간")).not.toBeInTheDocument();
    expect(screen.queryByText(/저장 공간이 부족/)).not.toBeInTheDocument();
  });

  it("볼 수만 있으면 403, 볼 수 없으면 404 화면이다", async () => {
    start(NEW, { can_edit: false });
    expect(await heading("이 페이지를 볼 권한이 없습니다")).toBeInTheDocument();
  });

  it("볼 수 없으면 404 화면이다", async () => {
    start(NEW, {}, { [GET]: [() => errorResponse(404, "NOT_FOUND")] });
    expect(await heading("페이지를 찾을 수 없습니다")).toBeInTheDocument();
  });

  it("고른 파일만 있어도 떠날 때 묻고, 로그인이 끝나면 글만 되살린다", async () => {
    let signedIn = true;
    await openNew(released, {
      "GET /api/me": [
        () => (signedIn ? Response.json(member) : errorResponse(401, "UNAUTHENTICATED")),
      ],
      "POST /api/auth/login": [
        () => {
          signedIn = true;
          return Response.json(member);
        },
      ],
    });
    await pick(MB);
    await userEvent.click(screen.getByRole("link", { name: "취소" }));
    expect(await screen.findByRole("dialog", { name: LEAVE })).toBeInTheDocument();
    await userEvent.click(button("계속 작성"));
    expect(fireEvent(window, new Event("beforeunload", { cancelable: true }))).toBe(false);
    await name("1.4.0");
    signedIn = false;
    await userEvent.click(button("새 버전 만들기"));
    await heading("로그인");
    await userEvent.type(screen.getByLabelText(/^이메일/), "user@example.com");
    await userEvent.type(screen.getByLabelText("비밀번호"), "password-1234");
    await userEvent.click(button("로그인"));
    await heading("새 버전");
    expect(field("버전 필수")).toHaveValue("1.4.0");
    expect(
      screen.getByText("로그인하기 전에 입력하던 내용을 되살렸습니다. 파일은 다시 골라 주세요."),
    ).toBeInTheDocument();
  });
});

describe("수정 화면", () => {
  const openEdit = async (overrides: Partial<Program> = released, answers: Answers = {}) => {
    const app = start(EDIT, overrides, answers);
    await heading("프로그램 수정");
    return app;
  };

  it("버전 기록이 있으면 버전을 비울 수 없고, 새 버전으로 안내한다", async () => {
    const { calls } = await openEdit();
    expect(field("버전")).toHaveAccessibleDescription(/^지금 버전의 이름만 고칩니다\./);
    expect(screen.getByRole("link", { name: "새 버전 만들기" })).toHaveAttribute("href", NEW);
    expect(screen.getByText(/새 버전을 내는 것이라면 파일을 지우지 말고/)).toBeInTheDocument();
    await userEvent.clear(field("버전"));
    await userEvent.click(button("저장"));
    expect(await screen.findByText("오류: 버전을 입력해 주세요.")).toBeInTheDocument();
    expect(bodies(calls, "PATCH")).toEqual([]);
  });

  it("더 넓게 공개할 때만 이전 버전도 보이게 됨을 알린다", async () => {
    await openEdit({ ...released, visibility: "members" });
    const text = "이전 버전의 변경 내용과 설치 파일 1개도 함께 보이게 됩니다.";
    await userEvent.click(screen.getByRole("radio", { name: "비공개" }));
    expect(screen.queryByText(text)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("radio", { name: "전체 공개" }));
    expect(screen.getByText(text)).toHaveAttribute("role", "status");
  });

  it("이전 파일만 있어도 웹사이트로 바꾸지 못하고, 변경 이력으로 간다", async () => {
    await openEdit({ ...released, installers: [] });
    await userEvent.click(screen.getByRole("radio", { name: "웹사이트" }));
    expect(
      screen.getByText("오류: 이전 버전을 포함해 설치 파일을 먼저 삭제해 주세요."),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "파일 관리로 이동" })).toHaveLength(1);
    await userEvent.click(screen.getByRole("link", { name: "변경 이력에서 1개 지우기" }));
    await userEvent.click(await screen.findByRole("button", { name: "나가기" }));
    await heading("MyTool");
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 2, name: "변경 이력" })).toHaveFocus(),
    );
  });

  it("용량이 모자라면 이전 파일도 들어감을 알린다", async () => {
    await openEdit(released, {
      "GET /api/me": [
        () =>
          Response.json({ ...member, storage: { ...member.storage, quota_bytes: 0 } }),
      ],
    });
    await userEvent.upload(
      document.querySelector<HTMLInputElement>("input[data-kind=installer]")!,
      new File(["x"], "big.exe"),
    );
    expect(
      await screen.findByText("이전 버전의 설치 파일 1개도 용량에 들어갑니다."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "이전 버전의 파일 지우기" })).toHaveAttribute(
      "href",
      DETAIL,
    );
  });
});

it("프로그램을 지울 때 이전 버전의 파일과 변경 이력도 알린다", async () => {
  await openDetail();
  await userEvent.click(button("삭제"));
  expect(screen.getByRole("dialog")).toHaveTextContent(
    "설치 파일 2개(이전 버전 1개 포함)도 함께 지워집니다. 변경 이력도 모두 지워집니다.",
  );
});

describe("다시 정리의 버전", () => {
  const JOB = "0193f5a0-4444-7000-8000-000000000001";
  const url = "https://github.com/example/mytool";
  const draft: ImportDraft = {
    name: program.name,
    type: "local",
    summary: "새 소개",
    description: null,
    features: [],
    tech_stack: [],
    install_guide: null,
    usage_guide: null,
    tags: [],
    version: "2.0.0",
    website_url: null,
  };
  const job = {
    id: JOB,
    status: "succeeded",
    github_url: url,
    program_id: program.id,
    is_private: false,
    error_code: null,
    message: null,
    retry_at: null,
    draft,
    created_at: "2026-12-26T01:00:00.000Z",
    finished_at: null,
  };
  const PATCH = `PATCH /api${DETAIL}`;
  async function compare(overrides: Partial<Program>, answers: Answers = {}) {
    const saved = { ...overrides, github_url: url };
    const app = start(`${REIMPORT}?job=${JOB}`, saved, {
      [`GET /api/imports/${JOB}`]: [() => Response.json(job)],
      [PATCH]: [answer(saved)],
      ...answers,
    });
    await screen.findByRole("button", { name: "고른 항목 적용" });
    return app;
  }
  const row = (label: string) => screen.getByRole("checkbox", { name: `${label} 바꾸기` });

  it("고르지 않으면 보내지 않고, 새 버전이면 버전을 빼고 적용한 뒤 이름을 넘긴다", async () => {
    const { calls, router } = await compare(released);
    await userEvent.click(row("한 줄 소개"));
    await userEvent.click(row("버전"));
    const group = screen.getByRole("radiogroup", { name: /^버전을 어떻게 바꿀까요/ });
    for (const radio of within(group).getAllByRole("radio")) expect(radio).not.toBeChecked();
    await userEvent.click(button("고른 항목 적용"));
    expect(group).toHaveAccessibleDescription("오류: 버전을 어떻게 바꿀지 골라 주세요.");
    expect(within(group).getAllByRole("radio")[0]).toHaveFocus();
    expect(bodies(calls, "PATCH")).toEqual([]);

    await userEvent.click(screen.getByRole("radio", { name: "새 버전으로 기록" }));
    await userEvent.click(button("적용하고 새 버전 만들기"));
    await heading("새 버전");
    expect(bodies(calls, "PATCH")).toEqual([
      { summary: "새 소개", import_job_id: JOB, expected_updated_at: program.updated_at },
    ]);
    expect(field("버전 필수")).toHaveValue("2.0.0");
    expect(router.state.location.search).toBe("");
    expect(
      screen.getByText("고른 항목 1개를 적용했습니다. 이어서 새 버전을 만들어 주세요."),
    ).toBeInTheDocument();
  });

  it("이름만 고치면 지금처럼 버전을 보낸다", async () => {
    const { calls } = await compare(released);
    await userEvent.click(row("버전"));
    await userEvent.click(screen.getByRole("radio", { name: "이름만 고치기" }));
    await userEvent.click(button("고른 항목 적용"));
    await screen.findByText("고른 항목 1개를 적용했습니다.");
    expect(bodies(calls, "PATCH")).toEqual([expect.objectContaining({ version: "2.0.0" })]);
  });

  it("버전만 골라 보낸 응답을 잃으면 성공으로 보지 않고 다시 보내게 한다", async () => {
    const saved = { ...released, github_url: url };
    const { calls } = await compare(released, { [PATCH]: [offline, answer(saved)] });
    await userEvent.click(row("버전"));
    await userEvent.click(screen.getByRole("radio", { name: "새 버전으로 기록" }));
    await userEvent.click(button("적용하고 새 버전 만들기"));
    await screen.findByRole("alert");
    await userEvent.click(button("적용하고 새 버전 만들기"));
    await heading("새 버전");
    expect(bodies(calls, "PATCH")).toHaveLength(2);
    expect(screen.getByText("이어서 새 버전을 만들어 주세요.")).toBeInTheDocument();
  });

  it("지금 버전 이름도 파일도 기록도 없으면 묻지 않는다", async () => {
    const { calls } = await compare({ version: null });
    await userEvent.click(row("버전"));
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
    await userEvent.click(button("고른 항목 적용"));
    await screen.findByText("고른 항목 1개를 적용했습니다.");
    expect(bodies(calls, "PATCH")).toEqual([expect.objectContaining({ version: "2.0.0" })]);
  });
});
