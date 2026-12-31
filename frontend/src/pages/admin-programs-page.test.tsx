import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";

import type { ProgramItem } from "../features/programs/program";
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

const PATH = "/admin/programs";
const LIST = "GET /api/programs";
const DETAIL = `GET /api/programs/${program.id}`;
const DELETE = `DELETE /api/programs/${program.id}`;
const OWNER = "0193f5a0-4444-7000-8000-000000000002";
const admin = { ...member, name: "관리자", role: "admin" as const };
const suspended = { name: "이수아", suspended: true };
const item = (overrides: Partial<ProgramItem> = {}): ProgramItem => ({
  ...programItem,
  owner: { name: "이수아", suspended: false },
  ...overrides,
});
const other = item({ id: "0193f5a0-2222-7000-8000-000000000002", name: "다른 도구" });
const file = {
  id: "f",
  kind: "installer" as const,
  original_name: "a.zip",
  size: 1,
  sha256: "",
  created_at: program.created_at,
};
const detail = () =>
  Response.json({ ...program, owner: suspended, is_owner: false, installers: [file, file] });
const list =
  (items: ProgramItem[], overrides?: Parameters<typeof listResponse>[1]) => () =>
    listResponse(items, overrides);
const notFound = () => errorResponse(404, "NOT_FOUND");
const noContent = () => new Response(null, { status: 204 });
const offline = () => Promise.reject<Response>(new TypeError("Failed to fetch"));

const heading = (name: string) => screen.findByRole("heading", { level: 1, name });
const button = (name: string) => screen.getByRole("button", { name });
const SUSPENDED = "정지된 회원 · 관리자만 볼 수 있음";

async function open(answers: Parameters<typeof stubApi>[0] = {}, path = PATH) {
  const stub = stubApi({
    "GET /api/me": [() => Response.json(admin)],
    [LIST]: [list([item(), other])],
    [DETAIL]: [detail],
    ...answers,
  });
  const app = renderApp(path);
  await heading("프로그램 관리");
  return { ...stub, ...app };
}

describe("목록", () => {
  it("회원에게는 403 화면이고 목록을 부르지 않는다", async () => {
    const { calls } = stubApi({ "GET /api/me": [() => Response.json(member)] });
    renderApp(PATH);
    await heading("이 페이지를 볼 권한이 없습니다");
    expect(calls).toEqual([]);
  });

  it("등록자, 공개 범위, 정지 표시와 버튼을 표로 보여 준다", async () => {
    await open({ [LIST]: [list([item({ visibility: "public", owner: suspended }), other])] });
    const table = await screen.findByRole("table", { name: "프로그램" });
    const [, first, second] = within(table).getAllByRole("row") as HTMLElement[];
    expect(first).toHaveTextContent("전체 공개");
    expect(first).toHaveTextContent(SUSPENDED);
    expect(first).toHaveTextContent("이수아");
    expect(second).toHaveTextContent("비공개");
    expect(second).not.toHaveTextContent(SUSPENDED);
    expect(within(first!).getByRole("link", { name: "MyTool" })).toHaveAttribute(
      "href",
      `/programs/${program.id}`,
    );
    expect(within(first!).getByRole("link", { name: "MyTool 수정" })).toHaveAttribute(
      "href",
      `/programs/${program.id}/edit`,
    );
    expect(within(first!).getByRole("button", { name: "MyTool 삭제" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "프로그램 등록" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "공개 범위" })).not.toBeInTheDocument();
  });

  it("등록자 조건은 이름으로 보이고 필터 수에 넣지 않으며 지울 수 있다", async () => {
    const { router } = await open(
      { [`${LIST}?type=local&owner_id=${OWNER}`]: [list([item()])], [`${LIST}?type=local`]: [list([other])] },
      `${PATH}?type=local&owner_id=${OWNER}`,
    );
    expect(button("필터 (1)")).toBeInTheDocument();
    await userEvent.click(
      await screen.findByRole("button", { name: "등록자: 이수아 조건 지우기" }),
    );
    await screen.findByText("다른 도구");
    expect(router.state.location.search).toBe("?type=local");
  });

  it("그 회원의 프로그램이 없으면 이름 대신 선택한 회원이라고 쓴다", async () => {
    await open({ [`${LIST}?owner_id=${OWNER}`]: [list([])] }, `${PATH}?owner_id=${OWNER}`);
    await screen.findByText("선택한 회원이 등록한 프로그램이 없습니다.");
    expect(button("등록자: 선택한 회원 조건 지우기")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "조건 모두 지우기" })).toHaveLength(2);
  });

  it("하나도 없으면 등록 버튼 없이 알린다", async () => {
    await open({ [LIST]: [list([])] });
    await screen.findByText("아직 등록된 프로그램이 없습니다.");
    expect(
      within(screen.getByRole("main")).queryByRole("link", { name: "프로그램 등록" }),
    ).not.toBeInTheDocument();
  });

  it("홈은 등록자 조건을 읽지 않고, 카드에 정지 표시를 한다", async () => {
    stubApi({
      "GET /api/me": [() => Response.json(admin)],
      [LIST]: [list([item({ owner: suspended })])],
    });
    renderApp(`/?owner_id=${OWNER}`);
    expect(await screen.findByText(SUSPENDED)).toBeInTheDocument();
  });

  it("상세에도 정지 표시를 한다", async () => {
    stubApi({ "GET /api/me": [() => Response.json(admin)], [DETAIL]: [detail] });
    renderApp(`/programs/${program.id}`);
    await heading("MyTool");
    expect(screen.getByText(SUSPENDED)).toBeInTheDocument();
  });
});

describe("삭제", () => {
  async function openDialog(...args: Parameters<typeof open>) {
    const app = await open(...args);
    await userEvent.click(await screen.findByRole("button", { name: "MyTool 삭제" }));
    return app;
  }
  const confirm = () => userEvent.click(button("프로그램 삭제"));

  it("등록자와 파일 수를 알리고, 지우면 목록에 남아 알림으로 초점을 옮긴다", async () => {
    const { router } = await openDialog({
      [LIST]: [list([item(), other]), list([other])],
      [DELETE]: [noContent],
    });
    const dialog = screen.getByRole("dialog", { name: "MyTool 프로그램을 삭제할까요?" });
    expect(button("취소")).toHaveFocus();
    await waitFor(() =>
      expect(dialog).toHaveAccessibleDescription(
        /^등록자 이수아 설치 파일 2개도 함께 지워집니다\. 받은 의견과 답변도 모두 지워집니다\. 되돌릴 수 없습니다\. 등록한 회원에게 알림이 가지 않습니다\.$/,
      ),
    );
    await confirm();
    const notice = await screen.findByText("MyTool 프로그램을 삭제했습니다.");
    expect(notice.parentElement).toHaveFocus();
    expect(screen.queryByRole("link", { name: "MyTool" })).not.toBeInTheDocument();
    expect(await screen.findByText("프로그램 1개")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(PATH);
  });

  it("상세를 받지 못해도 지울 수 있다", async () => {
    await openDialog({
      [DETAIL]: [() => errorResponse(422, "VALIDATION_ERROR")],
      [DELETE]: [noContent],
    });
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "올린 이미지와 설치 파일도 함께 지워집니다. 받은 의견과 답변도 모두 지워집니다. 되돌릴 수 없습니다.",
    );
    await confirm();
    await screen.findByText("MyTool 프로그램을 삭제했습니다.");
  });

  it("Esc로 닫으면 삭제 버튼으로 돌아간다", async () => {
    const { calls } = await openDialog();
    await userEvent.keyboard("{Escape}");
    expect(button("MyTool 삭제")).toHaveFocus();
    expect(calls.every(([, init]) => init?.method === "GET")).toBe(true);
  });

  it("대화 상자를 여는 사이에 지워졌으면 닫고 알린다", async () => {
    await openDialog({ [DETAIL]: [notFound] });
    expect(await screen.findByText("이미 삭제된 프로그램입니다.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("응답을 잃었지만 남아 있으면 대화 상자에 오류를 보여 준다", async () => {
    await openDialog({ [DELETE]: [offline] });
    await confirm();
    expect(await screen.findByRole("alert")).toHaveTextContent("서버에 연결하지 못했습니다.");
  });

  it("쪽의 마지막 프로그램을 지우면 마지막 쪽으로 옮긴다", async () => {
    const { router } = await openDialog(
      {
        [`${LIST}?page=2`]: [
          list([item()], { total: 25, page: 2 }),
          list([], { total: 24, page: 2 }),
        ],
        [LIST]: [list([other], { total: 24 })],
        [DELETE]: [noContent],
      },
      `${PATH}?page=2`,
    );
    await confirm();
    await screen.findByText("다른 도구");
    expect(router.state.location.search).toBe("");
    expect(screen.getByText("MyTool 프로그램을 삭제했습니다.").parentElement).toHaveFocus();
  });
});
