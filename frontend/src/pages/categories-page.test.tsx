import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";

import type { Category } from "../features/programs/category";
import {
  errorResponse,
  listResponse,
  member,
  preloadPages,
  programItem,
  renderApp,
  stubApi,
} from "../test-utils";

beforeAll(() => preloadPages());

const PATH = "/admin/categories";
const LIST = "GET /api/categories";
const POST = "POST /api/admin/categories";
const admin = { ...member, role: "admin" as const };
const utility = { id: "c-1", name: "유틸리티", sort_order: 10 };
const work = { id: "c-2", name: "업무", sort_order: 20 };
const PATCH = `PATCH /api/admin/categories/${utility.id}`;
const DELETE = `DELETE /api/admin/categories/${utility.id}`;
const COUNT = `GET /api/programs?category_id=${utility.id}&size=1`;

const signedIn = () => Response.json(admin);
const listed =
  (...items: Category[]) =>
  () =>
    Response.json({ items });
const saved = (category: Category, status = 200) => () => Response.json(category, { status });
const offline = () => Promise.reject<Response>(new TypeError("Failed to fetch"));
const notFound = () => errorResponse(404, "NOT_FOUND");
const taken = () =>
  errorResponse(422, "VALIDATION_ERROR", { name: "이미 있는 분류입니다." });

const heading = (name: string) => screen.findByRole("heading", { level: 1, name });
const button = (name: string) => screen.getByRole("button", { name });
const listHeading = () => screen.getByRole("heading", { level: 2, name: "분류 목록" });
const rows = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("cell")[0]!.textContent);
const addPanel = () => within(screen.getByRole("region", { name: "분류 추가" }));
const editForm = (name = "유틸리티") => within(screen.getByRole("form", { name: `${name} 수정` }));
const sent = (calls: ReturnType<typeof stubApi>["calls"], method: string) =>
  calls
    .filter(([, init]) => init?.method === method)
    .map(([, init]) => JSON.parse(String(init?.body)) as unknown);

async function open(answers: Parameters<typeof stubApi>[0] = {}) {
  const stub = stubApi({
    "GET /api/me": [signedIn],
    [LIST]: [listed(utility, work)],
    ...answers,
  });
  const app = renderApp(PATH);
  await heading("분류 관리");
  return { ...stub, ...app };
}

async function openList(answers: Parameters<typeof stubApi>[0] = {}) {
  const app = await open(answers);
  await screen.findByRole("table");
  return app;
}

async function replace(input: HTMLElement, text: string) {
  await userEvent.clear(input);
  if (text) await userEvent.type(input, text);
}

describe("들어가기", () => {
  it("관리자의 사이드바에서 회원 관리와 프로그램 관리 다음에 있다", async () => {
    await open();
    const [sidebar] = screen.getAllByRole("navigation", { name: "주 메뉴" });
    const links = within(sidebar!).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual([
      "프로그램",
      "즐겨찾기",
      "내 프로그램",
      "의견함",
      "내 설정",
      "회원 관리",
      "프로그램 관리",
      "분류 관리",
      "연동과 한도",
    ]);
    expect(links[7]).toHaveAttribute("aria-current", "page");
  });

  it("회원에게는 메뉴가 없고 403 화면이다", async () => {
    const { calls } = stubApi({ "GET /api/me": [() => Response.json(member)] });
    renderApp(PATH);
    await heading("이 페이지를 볼 권한이 없습니다");
    expect(screen.queryByRole("link", { name: "분류 관리" })).not.toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it("방문자는 로그인 화면으로 보낸다", async () => {
    stubApi();
    const { router } = renderApp(PATH);
    await heading("로그인");
    expect(router.state.location.search).toBe("?next=%2Fadmin%2Fcategories");
  });
});

describe("화면을 연 뒤 회원으로 강등되었을 때", () => {
  const demoted = () => Response.json(member);

  it("추가가 거절된 이유를 알리고, 다시 확인하면 403 화면으로 바꾸고 메뉴를 뺀다", async () => {
    // 처음 조회와 화면을 연 뒤의 재확인은 관리자, 추가 직전의 확인부터 회원이다.
    const { queryClient } = await openList({
      "GET /api/me": [signedIn, signedIn, demoted],
      [POST]: [() => errorResponse(403, "FORBIDDEN")],
    });
    await userEvent.type(addPanel().getByRole("textbox", { name: "분류 이름 필수" }), "생산성{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("FORBIDDEN 문구");

    await act(() => queryClient.invalidateQueries({ queryKey: ["me"] }));
    await heading("이 페이지를 볼 권한이 없습니다");
    expect(screen.queryByRole("link", { name: "분류 관리" })).not.toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("삭제를 누르면 확인 대화 상자 대신 403 화면이 되고 아무것도 지우지 않는다", async () => {
    const { calls } = await openList({ "GET /api/me": [signedIn, signedIn, demoted] });
    await userEvent.click(button("유틸리티 삭제"));
    const title = await heading("이 페이지를 볼 권한이 없습니다");
    expect(title).toHaveFocus();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
  });
});

describe("목록", () => {
  it("이름, 프로그램 수, 순서, 관리 버튼을 표로 보여 준다", async () => {
    await openList({ [COUNT]: [() => Response.json({ items: [], total: 32, page: 1, size: 1 })] });
    expect(screen.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "이름",
      "등록 프로그램",
      "순서",
      "관리",
    ]);
    expect(await screen.findByRole("cell", { name: /32개/ })).toBeInTheDocument();
    expect(rows()).toEqual(["유틸리티", "업무"]);
    expect(button("업무 수정")).toBeInTheDocument();
    expect(button("업무 삭제")).toBeInTheDocument();
  });

  it("비었으면 알린다", async () => {
    await open({ [LIST]: [listed()] });
    expect(
      await screen.findByText("아직 분류가 없습니다. 위에서 추가해 주세요."),
    ).toBeInTheDocument();
  });

  it("받지 못해도 추가 양식은 남고, 다시 시도한다", async () => {
    await open({ [LIST]: [() => errorResponse(400, "BAD_REQUEST"), listed(utility)] });
    expect(await screen.findByRole("alert")).toHaveTextContent("BAD_REQUEST 문구");
    expect(addPanel().getByRole("textbox", { name: "분류 이름 필수" })).toBeInTheDocument();

    await userEvent.click(button("다시 시도"));
    expect(listHeading()).toHaveFocus();
    await screen.findByRole("table");
    expect(rows()).toEqual(["유틸리티"]);
  });
});

describe("추가", () => {
  const name = () => addPanel().getByRole("textbox", { name: "분류 이름 필수" });
  const order = () => addPanel().getByRole("textbox", { name: "순서" });
  const added = { id: "c-3", name: "생산성", sort_order: 21 };

  it("순서를 비우면 보내지 않고, 입력을 비운 뒤 이름으로 돌아간다", async () => {
    const { calls } = await openList({
      [LIST]: [listed(utility, work), listed(utility, work, added)],
      [POST]: [saved(added, 201)],
    });
    await userEvent.type(name(), "  생산성 {Enter}");

    expect(await screen.findByText("생산성 분류를 추가했습니다.")).toBeInTheDocument();
    expect(sent(calls, "POST")).toEqual([{ name: "생산성" }]);
    expect(name()).toHaveValue("");
    expect(name()).toHaveFocus();
    expect(rows()).toEqual(["유틸리티", "업무", "생산성"]);
  });

  it("순서를 숫자로 보낸다", async () => {
    const { calls } = await openList({ [POST]: [saved(added, 201)] });
    await userEvent.type(name(), "생산성");
    await userEvent.type(order(), "0");
    await userEvent.click(button("추가"));
    await screen.findByText("생산성 분류를 추가했습니다.");
    expect(sent(calls, "POST")).toEqual([{ name: "생산성", sort_order: 0 }]);
  });

  it.each([
    [" ", "", "분류 이름을 입력해 주세요."],
    ["가".repeat(51), "", "50자까지 입력할 수 있습니다."],
    ["생산성", "10000", "0~9999 사이의 정수를 입력해 주세요."],
    ["생산성", "-1", "0~9999 사이의 정수를 입력해 주세요."],
    ["생산성", "1.5", "0~9999 사이의 정수를 입력해 주세요."],
  ])("이름 %j, 순서 %j은 보내지 않는다", async (nameText, orderText, message) => {
    const { calls } = await openList();
    fireEvent.change(name(), { target: { value: nameText } });
    fireEvent.change(order(), { target: { value: orderText } });
    await userEvent.click(button("추가"));
    expect(await screen.findByText(`오류: ${message}`)).toBeInTheDocument();
    expect(orderText ? order() : name()).toHaveFocus();
    expect(sent(calls, "POST")).toEqual([]);
  });

  it("이미 있는 이름이면 입력란에 알리고 입력을 남긴다", async () => {
    await openList({ [POST]: [taken] });
    await userEvent.type(name(), "업무{Enter}");
    expect(await screen.findByText("오류: 이미 있는 분류입니다.")).toBeInTheDocument();
    expect(name()).toHaveFocus();
    expect(name()).toHaveValue("업무");
  });

  it("권한을 잃었으면 이유를 알린다", async () => {
    await openList({ [POST]: [() => errorResponse(403, "FORBIDDEN")] });
    await userEvent.type(name(), "생산성{Enter}");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("FORBIDDEN 문구");
    expect(alert).toHaveFocus();
  });

  it("연달아 제출해도 한 번만 보낸다", async () => {
    const { calls } = await openList({ [POST]: [saved(added, 201)] });
    await userEvent.type(name(), "생산성");
    const form = name().closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await screen.findByText("생산성 분류를 추가했습니다.");
    expect(sent(calls, "POST")).toHaveLength(1);
  });

  it("로그인이 끝났으면 로그인 화면으로 보낸다", async () => {
    const { calls } = await openList({
      "GET /api/me": [signedIn, signedIn, () => errorResponse(401, "UNAUTHENTICATED")],
    });
    await userEvent.type(name(), "생산성{Enter}");
    await heading("로그인");
    expect(sent(calls, "POST")).toEqual([]);
  });
});

describe("수정", () => {
  const name = () => editForm().getByRole("textbox", { name: "분류 이름 필수" });
  const order = () => editForm().getByRole("textbox", { name: "순서 필수" });
  const edit = () => userEvent.click(button("유틸리티 수정"));

  it("그 행만 입력란이 되고, 바뀐 것만 Enter로 저장한 뒤 옮겨진 행의 버튼으로 돌아간다", async () => {
    const moved = { ...utility, sort_order: 30 };
    const { calls } = await openList({
      [LIST]: [listed(utility, work), listed(work, moved)],
      [PATCH]: [saved(moved)],
    });
    await edit();
    expect(name()).toHaveFocus();
    expect(name()).toHaveValue("유틸리티");
    expect(screen.queryByRole("button", { name: "유틸리티 삭제" })).not.toBeInTheDocument();

    await replace(order(), "30{Enter}");

    expect(await screen.findByText("유틸리티 분류를 저장했습니다.")).toBeInTheDocument();
    expect(sent(calls, "PATCH")).toEqual([{ sort_order: 30 }]);
    expect(rows()).toEqual(["업무", "유틸리티"]);
    expect(button("유틸리티 수정")).toHaveFocus();
  });

  it("Esc와 취소는 저장하지 않고 수정 버튼으로 돌아간다", async () => {
    const { calls } = await openList();
    await edit();
    await userEvent.type(name(), "2{Escape}");
    expect(button("유틸리티 수정")).toHaveFocus();
    await edit();
    expect(name()).toHaveValue("유틸리티");
    await userEvent.click(button("취소"));
    expect(button("유틸리티 수정")).toHaveFocus();
    expect(sent(calls, "PATCH")).toEqual([]);
  });

  it("한글을 조합하는 중의 Esc로는 닫히지 않는다", async () => {
    await openList();
    await edit();
    fireEvent.keyDown(name(), { key: "Escape", isComposing: true });
    expect(name()).toBeInTheDocument();
  });

  it("바뀐 것이 없으면 보내지 않고, 순서는 비울 수 없다", async () => {
    const { calls } = await openList();
    await edit();
    await userEvent.clear(order());
    await userEvent.click(button("저장"));
    expect(await screen.findByText("오류: 순서를 입력해 주세요.")).toBeInTheDocument();
    expect(order()).toHaveFocus();
    await userEvent.type(order(), "10{Enter}");
    expect(await screen.findByText("바뀐 내용이 없습니다.")).toBeInTheDocument();
    expect(sent(calls, "PATCH")).toEqual([]);
  });

  it("고치던 내용이 있을 때만 다른 행으로 옮기기 전에 묻는다", async () => {
    await openList();
    await edit();
    await userEvent.click(button("업무 수정"));
    expect(editForm("업무").getByDisplayValue("업무")).toHaveFocus();
    await userEvent.type(editForm("업무").getByDisplayValue("업무"), "용");

    await userEvent.click(button("유틸리티 수정"));
    const dialog = screen.getByRole("dialog", { name: "저장하지 않고 나갈까요?" });
    expect(within(dialog).getByRole("button", { name: "계속 작성" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(editForm("업무").getByDisplayValue("업무용")).toBeInTheDocument();

    await userEvent.click(button("유틸리티 수정"));
    await userEvent.click(button("나가기"));
    expect(name()).toHaveFocus();
    expect(screen.queryByRole("form", { name: "업무 수정" })).not.toBeInTheDocument();
  });

  it("이미 있는 이름이면 입력을 남긴다", async () => {
    await openList({ [PATCH]: [taken] });
    await edit();
    await replace(name(), "업무{Enter}");
    expect(await screen.findByText("오류: 이미 있는 분류입니다.")).toBeInTheDocument();
    expect(name()).toHaveFocus();
    expect(name()).toHaveValue("업무");
  });

  it("이미 삭제된 분류면 알리고 목록을 다시 부른다", async () => {
    await openList({ [LIST]: [listed(utility, work), listed(work)], [PATCH]: [notFound] });
    await edit();
    await replace(name(), "도구{Enter}");
    expect(await screen.findByText("이미 삭제된 분류입니다.")).toBeInTheDocument();
    expect(listHeading()).toHaveFocus();
    await waitFor(() => expect(rows()).toEqual(["업무"]));
  });

  it("고치는 동안 다른 곳에서 지워졌으면 알린다", async () => {
    const { queryClient } = await openList({ [LIST]: [listed(utility, work), listed(work)] });
    await edit();
    await act(() => queryClient.invalidateQueries({ queryKey: ["categories"] }));
    expect(await screen.findByText("이미 삭제된 분류입니다.")).toBeInTheDocument();
    expect(listHeading()).toHaveFocus();
  });

  it("응답을 잃은 뒤 처음 값으로 되돌리면 그 값을 보낸다", async () => {
    const { calls } = await openList({ [PATCH]: [offline, saved(utility)] });
    await edit();
    await replace(name(), "도구{Enter}");
    expect(await screen.findByRole("alert")).toHaveFocus();
    await replace(name(), "유틸리티{Enter}");
    await screen.findByText("유틸리티 분류를 저장했습니다.");
    expect(sent(calls, "PATCH")).toEqual([
      { name: "도구" },
      { name: "유틸리티", sort_order: 10 },
    ]);
  });
});

describe("삭제", () => {
  const ask = async () => {
    await userEvent.click(button("유틸리티 삭제"));
    return screen.getByRole("dialog", { name: "유틸리티 분류를 삭제할까요?" });
  };
  const confirm = () => userEvent.click(button("분류 삭제"));
  const deleted = () => new Response(null, { status: 204 });
  const counted = () => listResponse([programItem], { total: 32, size: 1 });

  it("프로그램 수를 알리고, 취소하면 삭제 버튼으로 돌아간다", async () => {
    const { calls } = await openList({ [COUNT]: [counted] });
    const dialog = await ask();
    expect(within(dialog).getByRole("button", { name: "취소" })).toHaveFocus();
    await waitFor(() =>
      expect(dialog).toHaveAccessibleDescription(
        "이 분류의 프로그램 32개는 '분류 없음'이 됩니다. 프로그램은 지워지지 않습니다. 되돌릴 수 없습니다.",
      ),
    );
    await userEvent.keyboard("{Escape}");
    expect(button("유틸리티 삭제")).toHaveFocus();
    expect(calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
  });

  it("세지 못해도 지울 수 있고, 목록 제목으로 옮긴다", async () => {
    const { queryClient } = await openList({
      [LIST]: [listed(utility, work), listed(work)],
      [COUNT]: [() => errorResponse(400, "BAD_REQUEST")],
      [DELETE]: [deleted],
    });
    // 분류 이름이 들어 있는 프로그램 캐시
    queryClient.setQueryData(["programs", "detail", "p"], {});
    const dialog = await ask();
    expect(dialog).toHaveAccessibleDescription(/^이 분류의 프로그램은 '분류 없음'이 됩니다\./);
    await confirm();
    expect(await screen.findByText("유틸리티 분류를 삭제했습니다.")).toBeInTheDocument();
    expect(listHeading()).toHaveFocus();
    expect(rows()).toEqual(["업무"]);
    expect(queryClient.getQueryState(["programs", "detail", "p"])?.isInvalidated).toBe(true);
  });

  it("이미 없으면 알리고 목록을 다시 부른다", async () => {
    await openList({
      [LIST]: [listed(utility, work), listed(work)],
      [COUNT]: [counted],
      [DELETE]: [notFound],
    });
    await ask();
    await confirm();
    expect(await screen.findByText("이미 삭제된 분류입니다.")).toBeInTheDocument();
    expect(rows()).toEqual(["업무"]);
  });

  it("거절되면 대화 상자에 이유를 보여 준다", async () => {
    await openList({ [COUNT]: [counted], [DELETE]: [() => errorResponse(403, "FORBIDDEN")] });
    const dialog = await ask();
    await confirm();
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("FORBIDDEN 문구");
  });

  it("응답을 잃으면 목록을 확인해 남아 있을 때만 오류를 보여 준다", async () => {
    await openList({
      [LIST]: [listed(utility, work), listed(utility, work), listed(work)],
      [COUNT]: [counted],
      [DELETE]: [offline],
    });
    const dialog = await ask();
    await confirm();
    expect(await within(dialog).findByRole("alert")).toBeInTheDocument();
    await confirm();
    expect(await screen.findByText("이미 삭제된 분류입니다.")).toBeInTheDocument();
  });
});
