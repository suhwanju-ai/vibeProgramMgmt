import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";

import type { Integrations, ModelDockSettings } from "../features/admin/integrations";
import { errorResponse, member, preloadPages, renderApp, stubApi } from "../test-utils";

beforeAll(() => preloadPages());

const PATH = "/admin/integrations";
const GET = "GET /api/admin/integrations";
const PUT = "PUT /api/admin/integrations";
const TEST = "POST /api/admin/integrations/modeldock/test";
const KEY = "md-secret-0123456789";
const REENTER = "주소를 바꾸려면 API 키를 다시 입력해 주세요.";

const saved: Integrations = {
  modeldock: {
    base_url: "https://modeldock.example.com",
    model: "my-model",
    timeout_seconds: 120,
    max_input_chars: 24_000,
    api_key: { registered: true, last4: "91c2", updated_at: "2026-12-26T01:00:00.000Z" },
  },
  limits: { import_daily_limit: 20, storage_user_quota_bytes: 2 * 1024 ** 3 },
};
const noKey = { registered: false, last4: null, updated_at: null } as const;
const fresh: Integrations = {
  ...saved,
  modeldock: { ...saved.modeldock, base_url: null, model: null, api_key: noKey },
};
const withDock = (change: Partial<ModelDockSettings>): Integrations => ({
  ...saved,
  modeldock: { ...saved.modeldock, ...change },
});

const signedIn = () => Response.json({ ...member, role: "admin" });
const answer = (body: unknown) => () => Response.json(body);
const offline = () => Promise.reject<Response>(new TypeError("Failed to fetch"));
const connected = answer({
  ok: true,
  duration_ms: 812,
  error_code: null,
  message: "연결되었습니다.",
});
function later() {
  let respond!: (response: Response) => void;
  const promise = new Promise<Response>((resolve) => (respond = resolve));
  return { wait: () => promise, respond: (response: Response) => act(async () => respond(response)) };
}

const heading = (name: string) => screen.findByRole("heading", { level: 1, name });
const button = (name: string) => screen.getByRole("button", { name });
const radio = (name: string) => screen.getByRole("radio", { name });
const field = (name: string) => screen.getByRole("textbox", { name });
const address = () => field("ModelDock 주소");
const keyInput = () => screen.getByLabelText("새 API 키", { selector: "input" });
const queryKeyInput = () => screen.queryByLabelText("새 API 키", { selector: "input" });
const dock = () => screen.getByRole("region", { name: "ModelDock 연결" });
const limits = () => screen.getByRole("region", { name: "사용 한도" });
const saveDock = () => button("ModelDock 연결 저장");
const saveLimits = () => button("사용 한도 저장");
const testButton = () => button("연결 시험");
const sent = (calls: ReturnType<typeof stubApi>["calls"], method: string) =>
  calls
    .filter(([, init]) => init?.method === method)
    .map(([, init]) => JSON.parse(String(init?.body)) as unknown);

async function open(answers: Parameters<typeof stubApi>[0] = {}) {
  const stub = stubApi({ "GET /api/me": [signedIn], [GET]: [answer(saved)], ...answers });
  const app = renderApp(PATH);
  await heading("연동과 한도 설정");
  return { ...stub, ...app };
}

async function replace(input: HTMLElement, text: string) {
  await userEvent.clear(input);
  if (text) await userEvent.type(input, text);
}

describe("들어가기와 메뉴", () => {
  it("회원은 403 화면이고 설정을 부르지 않는다", async () => {
    const { calls } = stubApi({ "GET /api/me": [answer(member)] });
    renderApp(PATH);
    await heading("이 페이지를 볼 권한이 없습니다");
    expect(screen.queryByRole("button", { name: "관리" })).not.toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it("방문자는 로그인 화면으로 보낸다", async () => {
    stubApi();
    const { router } = renderApp(PATH);
    await heading("로그인");
    expect(router.state.location.search).toBe("?next=%2Fadmin%2Fintegrations");
  });

  it("사이드바에서 관리자 메뉴는 다른 묶음에 있다", async () => {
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
    expect(links[8]).toHaveAttribute("aria-current", "page");
    const groups = within(sidebar!).getAllByRole("list");
    expect(groups.map((group) => within(group).getAllByRole("link").length)).toEqual([5, 4]);
    expect(within(sidebar!).getByRole("list", { name: "운영 관리" })).toContainElement(links[5]!);
  });

  it("아래쪽 탭의 관리 버튼이 목록을 여닫는다", async () => {
    const { router } = await open();
    const tabs = within(screen.getAllByRole("navigation", { name: "주 메뉴" })[1]!);
    const toggle = tabs.getByRole("button", { name: "관리" });
    expect(tabs.getAllByRole("link")).toHaveLength(4);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveClass("font-bold");

    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const list = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(within(list).getAllByRole("link").map((link) => link.textContent)).toEqual([
      "회원 관리",
      "프로그램 관리",
      "분류 관리",
      "연동과 한도",
    ]);
    expect(tabs.getByRole("link", { name: "연동과 한도" })).toHaveAttribute("aria-current", "page");
    await userEvent.tab();
    expect(tabs.getByRole("link", { name: "회원 관리" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute("aria-expanded", "false");

    await userEvent.click(toggle);
    await userEvent.click(document.querySelector("main")!);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");

    await userEvent.click(toggle);
    await userEvent.click(tabs.getByRole("link", { name: "분류 관리" }));
    expect(await heading("분류 관리")).toHaveFocus();
    expect(router.state.location.pathname).toBe("/admin/categories");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  it("불러오지 못하면 알리고 다시 시도한다", async () => {
    await act(async () => {
      stubApi({
        "GET /api/me": [signedIn],
        [GET]: [() => errorResponse(403, "FORBIDDEN"), answer(saved)],
      });
      renderApp(PATH);
    });
    await heading("화면을 불러오지 못했습니다");
    await userEvent.click(button("다시 시도"));
    expect(await heading("연동과 한도 설정")).toHaveFocus();
  });
});

describe("ModelDock 상태와 키", () => {
  it("저장된 상태를 보여 주고 연결됐다고 단정하지 않는다", async () => {
    await open();
    expect(document.title).toBe("연동과 한도 설정 | 프로그램 포털");
    expect(dock()).toHaveTextContent(
      "설정되어 있습니다. 동작하는지는 연결 시험으로 확인해 주세요.",
    );
    expect(dock()).not.toHaveTextContent("연결됨");
    expect(radio("저장된 키 사용")).toBeChecked();
    expect(radio("저장된 키 사용")).toHaveAccessibleDescription(
      "등록됨 · 끝 4자리 91c2 · 2026년 12월 26일 오전 10:00 저장",
    );
    expect(radio("키 없이 연결")).toHaveAccessibleDescription(/저장하면 등록된 키가 지워집니다/);
    expect(queryKeyInput()).not.toBeInTheDocument();
    expect(address()).toHaveAttribute("spellcheck", "false");
  });

  it("짧은 키는 끝 4자리를 빼고 보여 준다", async () => {
    await open({
      [GET]: [answer(withDock({ api_key: { ...saved.modeldock.api_key, last4: null } as never }))],
    });
    expect(radio("저장된 키 사용")).toHaveAccessibleDescription(
      "등록됨 · 2026년 12월 26일 오전 10:00 저장",
    );
  });

  it("설정한 적이 없으면 키 없이 연결이 처음 선택이다", async () => {
    await open({ [GET]: [answer(fresh)] });
    expect(dock()).toHaveTextContent(
      "아직 설정되지 않았습니다. 자동 정리는 GitHub 기본 정보만 채웁니다.",
    );
    expect(screen.queryByRole("radio", { name: "저장된 키 사용" })).not.toBeInTheDocument();
    expect(radio("키 없이 연결")).toBeChecked();
    expect(radio("키 없이 연결")).toHaveAccessibleDescription(
      "ModelDock 서버의 인증이 꺼져 있을 때만 고릅니다.",
    );
    expect(dock()).not.toHaveTextContent("연결이 해제");
  });

  it("주소가 바뀌면 저장된 키를 쓸 수 없고 되돌리면 다시 고른다", async () => {
    await open();
    await userEvent.type(address(), "/v1/");
    expect(radio("저장된 키 사용")).toBeChecked();

    await replace(address(), "https://other.example.com");
    expect(radio("저장된 키 사용")).toBeDisabled();
    expect(radio("새 키 입력")).toBeChecked();
    expect(screen.getByText(REENTER).closest("[role=status]")).not.toBeNull();
    expect(address()).toHaveFocus();

    await replace(address(), "https://ModelDock.example.com/");
    expect(screen.queryByText(REENTER)).not.toBeInTheDocument();
    expect(radio("저장된 키 사용")).toBeChecked();
  });

  it("친 새 키는 주소를 고쳐도 남고 되돌려도 선택을 옮기지 않는다", async () => {
    await open();
    await userEvent.type(address(), "x");
    await userEvent.type(keyInput(), KEY);
    await userEvent.type(address(), "y");
    expect(keyInput()).toHaveValue(KEY);
    await userEvent.type(address(), "{Backspace}{Backspace}");
    expect(radio("새 키 입력")).toBeChecked();
    expect(keyInput()).toHaveValue(KEY);
    expect(radio("저장된 키 사용")).toBeEnabled();
  });

  it("바뀐 주소는 키 없이 저장하지 않고 키 입력란에 알린다", async () => {
    const { calls } = await open();
    await userEvent.type(address(), "x");
    await userEvent.click(saveDock());
    await waitFor(() =>
      expect(keyInput()).toHaveAccessibleDescription(/오류: API 키를 입력해 주세요\./),
    );
    expect(keyInput()).toHaveFocus();
    expect(sent(calls, "PUT")).toEqual([]);
  });

  it("서버가 키를 다시 달라고 하면 키 묶음에 보여 준다", async () => {
    await open({ [PUT]: [() => errorResponse(422, "VALIDATION_ERROR", { api_key: REENTER })] });
    await replace(field("모델 이름"), "other");
    await userEvent.click(saveDock());
    const group = await screen.findByRole("radiogroup", { name: "API 키" });
    await waitFor(() => expect(group).toHaveAccessibleDescription(`오류: ${REENTER}`));
    expect(radio("저장된 키 사용")).toHaveFocus();
  });
});

describe("ModelDock 저장", () => {
  it("새 키를 저장하면 상태를 바꾸고 키를 어디에도 남기지 않는다", async () => {
    const next = withDock({
      base_url: "https://other.example.com",
      api_key: { registered: true, last4: "6789", updated_at: "2026-12-26T02:00:00.000Z" },
    });
    const { calls, queryClient } = await open({ [PUT]: [answer(next)] });
    await replace(address(), "https://Other.example.com/v1");
    await userEvent.type(keyInput(), `${KEY}{Enter}`);

    expect(await screen.findByText("저장했습니다.")).toBeInTheDocument();
    expect(sent(calls, "PUT")).toEqual([
      {
        modeldock: {
          base_url: "https://Other.example.com/v1",
          model: "my-model",
          timeout_seconds: 120,
          max_input_chars: 24_000,
          api_key: KEY,
        },
      },
    ]);
    expect(address()).toHaveValue("https://other.example.com");
    await waitFor(() => expect(radio("저장된 키 사용")).toBeChecked());
    expect(radio("저장된 키 사용")).toHaveAccessibleDescription(/끝 4자리 6789/);
    expect(queryKeyInput()).not.toBeInTheDocument();
    expect(saveDock()).toHaveFocus();
    await userEvent.click(radio("새 키 입력"));
    expect(keyInput()).toHaveValue("");

    const kept = [
      queryClient.getQueryCache().getAll().map(({ state }) => state),
      queryClient.getMutationCache().getAll().map(({ state }) => state),
      { ...localStorage },
      { ...sessionStorage },
    ];
    expect(JSON.stringify(kept)).not.toContain(KEY);
    expect(document.documentElement.outerHTML).not.toContain(KEY);
  });

  it("저장된 키를 쓰면 api_key를 보내지 않고, 쉼표가 든 숫자를 받는다", async () => {
    const { calls } = await open({ [PUT]: [answer(withDock({ max_input_chars: 17_000 }))] });
    await replace(field("입력 길이 상한(글자)"), "17,000");
    await userEvent.click(saveDock());
    await screen.findByText("저장했습니다.");
    const { base_url, model, timeout_seconds } = saved.modeldock;
    expect(sent(calls, "PUT")).toEqual([
      { modeldock: { base_url, model, timeout_seconds, max_input_chars: 17_000 } },
    ]);
    expect(field("입력 길이 상한(글자)")).toHaveValue("17000");

    await userEvent.type(field("모델 이름"), "2");
    expect(screen.queryByText("저장했습니다.")).not.toBeInTheDocument();
  });

  it("바뀐 것이 없으면 보내지 않는다", async () => {
    const { calls } = await open();
    await userEvent.type(address(), "/");
    await userEvent.click(saveDock());
    expect(await within(dock()).findByText("바뀐 내용이 없습니다.")).toBeInTheDocument();
    expect(sent(calls, "PUT")).toEqual([]);
  });

  it("키 없이 연결로 바꾸면 물은 뒤 지운다", async () => {
    const { calls } = await open({ [PUT]: [answer(withDock({ api_key: noKey }))] });
    await userEvent.click(radio("키 없이 연결"));
    await userEvent.click(saveDock());
    const dialog = await screen.findByRole("dialog", { name: "등록된 API 키를 지울까요?" });
    expect(dialog).toHaveAccessibleDescription(/지운 키는 되살릴 수 없습니다/);
    await userEvent.click(within(dialog).getByRole("button", { name: "취소" }));
    expect(saveDock()).toHaveFocus();
    expect(sent(calls, "PUT")).toEqual([]);

    await userEvent.click(saveDock());
    await userEvent.click(await screen.findByRole("button", { name: "지우고 저장" }));
    await screen.findByText("저장했습니다.");
    expect(sent(calls, "PUT")).toMatchObject([{ modeldock: { api_key: null } }]);
    await waitFor(() =>
      expect(screen.queryByRole("radio", { name: "저장된 키 사용" })).not.toBeInTheDocument(),
    );
    expect(radio("키 없이 연결")).toBeChecked();
  });

  it("주소를 비우면 해제됨을 알리고 키도 지운다", async () => {
    const { calls } = await open({
      [PUT]: [answer(withDock({ base_url: null, api_key: noKey }))],
    });
    await replace(address(), "");
    expect(
      screen.getByText("저장하면 ModelDock 연결이 해제되고 등록된 키도 지워집니다."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: "API 키" })).not.toBeInTheDocument();
    await userEvent.click(saveDock());
    await userEvent.click(await screen.findByRole("button", { name: "지우고 저장" }));
    await screen.findByText("저장했습니다.");
    expect(sent(calls, "PUT")).toMatchObject([{ modeldock: { base_url: null, api_key: null } }]);
    await screen.findByText(/^아직 설정되지 않았습니다/);
    expect(await screen.findByRole("radiogroup", { name: "API 키" })).toBeInTheDocument();
  });

  it("키가 없던 연결을 해제할 때는 키 이야기를 하지 않고 묻지 않는다", async () => {
    await open({
      [GET]: [answer(withDock({ api_key: noKey }))],
      [PUT]: [answer(withDock({ base_url: null, api_key: noKey }))],
    });
    await replace(address(), "");
    expect(screen.getByText("저장하면 ModelDock 연결이 해제됩니다.")).toBeInTheDocument();
    await userEvent.click(saveDock());
    expect(await screen.findByText("저장했습니다.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  describe("화면을 연 뒤 다른 관리자가 키를 등록했을 때", () => {
    const unaware = answer(withDock({ api_key: noKey }));
    const refused = () => errorResponse(422, "VALIDATION_ERROR", { api_key: REENTER });

    it("다른 값만 고쳐 저장하면 그 키를 지우지 않고 보여 준다", async () => {
      const { calls } = await open({
        [GET]: [unaware],
        [PUT]: [answer(withDock({ timeout_seconds: 90 }))],
      });
      await replace(field("제한 시간(초)"), "90");
      await userEvent.click(saveDock());
      await screen.findByText("저장했습니다.");
      const [body] = sent(calls, "PUT") as [{ modeldock: object }];
      expect(body.modeldock).not.toHaveProperty("api_key");
      await waitFor(() => expect(radio("저장된 키 사용")).toBeChecked());
    });

    it("주소를 바꾸면 거절된 이유와 등록된 키를 보여 준다", async () => {
      await open({ [GET]: [unaware, answer(saved)], [PUT]: [refused] });
      await userEvent.type(address(), "x");
      await userEvent.click(saveDock());
      await waitFor(() => expect(radio("저장된 키 사용")).toBeDisabled());
      expect(radio("새 키 입력")).toBeChecked();
      expect(keyInput()).toHaveAccessibleDescription(expect.stringContaining(`오류: ${REENTER}`));
      expect(address()).toHaveValue("https://modeldock.example.comx");
    });

    it("연결을 해제하면 알리고, 다시 저장할 때 지울지 묻는다", async () => {
      await open({ [GET]: [unaware, answer(saved)], [PUT]: [refused] });
      await replace(address(), "");
      await userEvent.click(saveDock());
      expect(await screen.findByRole("alert")).toHaveFocus();
      await screen.findByText("저장하면 ModelDock 연결이 해제되고 등록된 키도 지워집니다.");
      await userEvent.click(saveDock());
      await screen.findByRole("dialog", { name: "등록된 API 키를 지울까요?" });
    });
  });

  it("주소를 거절한 서버의 문구를 입력란에 보여 준다", async () => {
    const message = "http:// 또는 https://로 시작하는 ModelDock 서버 주소를 입력해 주세요.";
    await open({
      [GET]: [answer(fresh)],
      [PUT]: [() => errorResponse(422, "VALIDATION_ERROR", { base_url: message })],
    });
    await userEvent.type(address(), "http://169.254.169.254{Enter}");
    await waitFor(() =>
      expect(address()).toHaveAccessibleDescription(expect.stringContaining(`오류: ${message}`)),
    );
    expect(address()).toHaveFocus();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("응답을 잃으면 상태만 다시 확인하고 입력은 남긴다", async () => {
    const next = withDock({
      base_url: "https://other.example.com",
      api_key: { registered: true, last4: "6789", updated_at: "2026-12-26T02:00:00.000Z" },
    });
    await open({ [GET]: [answer(saved), answer(next)], [PUT]: [offline] });
    await replace(address(), "https://other.example.com");
    await userEvent.type(keyInput(), `${KEY}{Enter}`);

    expect(await screen.findByRole("alert")).toHaveTextContent(/^서버에 연결하지 못했습니다/);
    await waitFor(() =>
      expect(radio("저장된 키 사용")).toHaveAccessibleDescription(/끝 4자리 6789/),
    );
    expect(radio("새 키 입력")).toBeChecked();
    expect(keyInput()).toHaveValue(KEY);
  });

  it("다시 받은 값이 입력 중인 칸을 덮어쓰지 않는다", async () => {
    const { queryClient } = await open({
      [GET]: [
        answer(saved),
        answer(withDock({ model: "elsewhere", timeout_seconds: 300, max_input_chars: 9_000 })),
      ],
    });
    await replace(field("모델 이름"), "typing");
    await act(() => queryClient.invalidateQueries({ queryKey: ["admin", "integrations"] }));
    await waitFor(() => expect(field("제한 시간(초)")).toHaveValue("300"));
    expect(field("모델 이름")).toHaveValue("typing");
  });
});

describe("연결 시험", () => {
  it("저장하지 않은 값으로 시험하고 기다리는 동안 저장도 막는다", async () => {
    const { wait, respond } = later();
    const { calls, queryClient } = await open({ [TEST]: [wait] });
    await userEvent.type(address(), "x");
    await userEvent.type(keyInput(), KEY);
    await userEvent.click(testButton());

    expect(
      await screen.findByText(
        "ModelDock의 답을 기다리는 중입니다. 30초까지 걸릴 수 있습니다.",
      ),
    ).toBeInTheDocument();
    expect(button("시험 중…")).toHaveAttribute("aria-disabled", "true");
    expect(saveDock()).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(button("시험 중…"));
    await userEvent.click(saveDock());

    await respond(connected());
    const result = await screen.findByText(
      "연결되었습니다. 응답 시간 0.8초. 아직 저장하지 않았습니다.",
    );
    expect(result.closest("[role=status]")).not.toBeNull();
    expect(sent(calls, "PUT")).toEqual([]);
    expect(sent(calls, "POST")).toEqual([
      { base_url: "https://modeldock.example.comx", model: "my-model", api_key: KEY },
    ]);
    expect(
      JSON.stringify(queryClient.getMutationCache().getAll().map(({ state }) => state)),
    ).not.toContain(KEY);

    // 시험에 쓰이지 않는 값은 결과를 지우지 않는다.
    await userEvent.type(field("제한 시간(초)"), "0");
    expect(result).toBeInTheDocument();
    await userEvent.type(field("모델 이름"), "2");
    expect(screen.queryByText(/^연결되었습니다/)).not.toBeInTheDocument();
  });

  it("저장된 값이면 키를 보내지 않고 저장하지 않았다는 말도 하지 않는다", async () => {
    const { calls } = await open({ [TEST]: [connected] });
    await userEvent.click(testButton());
    expect(await screen.findByText("연결되었습니다. 응답 시간 0.8초.")).toBeInTheDocument();
    expect(sent(calls, "POST")).toEqual([
      { base_url: "https://modeldock.example.com", model: "my-model" },
    ]);
  });

  it("연결하지 못한 이유는 결과 자리에만 보여 준다", async () => {
    await open({
      [TEST]: [
        answer({ ok: false, duration_ms: 95, error_code: "MODELDOCK_AUTH", message: "키 문구" }),
      ],
    });
    await userEvent.click(testButton());
    expect(await screen.findByText("오류: 키 문구")).toHaveClass("text-danger");
    expect(document.querySelector("[data-invalid]")).toBeNull();
  });

  it("주소와 모델이 비었으면 보내지 않고 숫자는 검사하지 않는다", async () => {
    const { calls } = await open({ [GET]: [answer(fresh)] });
    await userEvent.clear(field("제한 시간(초)"));
    await userEvent.click(testButton());
    expect(address()).toHaveAccessibleDescription(/오류: ModelDock 주소를 입력해 주세요\./);
    expect(field("모델 이름")).toHaveAccessibleDescription(/오류: 모델 이름을 입력해 주세요\./);
    expect(field("제한 시간(초)")).not.toBeInvalid();
    expect(address()).toHaveFocus();
    expect(sent(calls, "POST")).toEqual([]);

    await userEvent.type(address(), "h");
    expect(address()).not.toHaveAttribute("aria-invalid");
  });

  it("서버의 입력 오류는 입력란에, 횟수 제한은 결과 자리에 보여 준다", async () => {
    await open({
      [TEST]: [
        () => errorResponse(422, "VALIDATION_ERROR", { base_url: "주소 문구" }),
        () => errorResponse(429, "RATE_LIMITED", {}, { "Retry-After": "5" }),
      ],
    });
    await userEvent.click(testButton());
    await waitFor(() => expect(address()).toHaveAccessibleDescription(/오류: 주소 문구/));
    expect(address()).toHaveFocus();
    await userEvent.click(testButton());
    expect(
      await screen.findByText(/^오류: RATE_LIMITED 문구 .+ 이후 다시 시도할 수 있습니다\.$/),
    ).toBeInTheDocument();
    expect(address()).not.toBeInvalid();
  });

  it("시험하는 동안 입력을 고치면 앞의 결과를 보여 주지 않는다", async () => {
    const { wait, respond } = later();
    await open({ [TEST]: [wait] });
    await userEvent.click(testButton());
    await screen.findByText(/^ModelDock의 답을/);
    await userEvent.type(field("모델 이름"), "2");
    await respond(connected());
    expect(await screen.findByText(/^시험하는 동안 입력이 바뀌었습니다/)).toBeInTheDocument();
    expect(screen.queryByText(/^연결되었습니다/)).not.toBeInTheDocument();
  });
});

describe("사용 한도", () => {
  it("한도만 보내고 용량이 바뀌면 회원 정보도 다시 부른다", async () => {
    const next = {
      ...saved,
      limits: { import_daily_limit: 0, storage_user_quota_bytes: 1536 * 1024 ** 2 },
    };
    const { calls, counts } = await open({ [PUT]: [answer(next)] });
    await replace(field("하루 자동 정리 횟수"), "0");
    await replace(field("회원별 파일 용량"), "1,536");
    expect(screen.getByRole("combobox", { name: "용량 단위" })).toHaveValue("GB");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "용량 단위" }), "MB");
    expect(field("회원별 파일 용량")).toHaveValue("1,536");
    const before = counts["GET /api/me"]!;
    await userEvent.click(saveLimits());

    expect(await within(limits()).findByText("저장했습니다.")).toBeInTheDocument();
    expect(within(dock()).queryByText("저장했습니다.")).not.toBeInTheDocument();
    expect(sent(calls, "PUT")).toEqual([{ limits: next.limits }]);
    // 보내기 직전의 확인과 저장한 뒤의 조회
    await waitFor(() => expect(counts["GET /api/me"]).toBe(before + 2));
    expect(field("회원별 파일 용량")).toHaveValue("1536");

    await userEvent.click(saveLimits());
    expect(await within(limits()).findByText("바뀐 내용이 없습니다.")).toBeInTheDocument();
    expect(sent(calls, "PUT")).toHaveLength(1);
  });

  it("오류를 숫자 입력란에 연결하고 단위를 고치면 다시 검사한다", async () => {
    const { calls } = await open();
    await replace(field("회원별 파일 용량"), "2000");
    await userEvent.click(saveLimits());
    await waitFor(() =>
      expect(field("회원별 파일 용량")).toHaveAccessibleDescription(
        /오류: 100MB부터 1TB까지 입력할 수 있습니다\./,
      ),
    );
    expect(field("회원별 파일 용량")).toHaveFocus();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "용량 단위" }), "MB");
    await waitFor(() => expect(field("회원별 파일 용량")).not.toBeInvalid());
    expect(sent(calls, "PUT")).toEqual([]);
  });

  it("보내는 동안 다시 보내지 않고, 실패하면 입력을 남긴다", async () => {
    const { wait, respond } = later();
    const { calls } = await open({ [PUT]: [wait] });
    await replace(field("하루 자동 정리 횟수"), "5");
    fireEvent.click(saveLimits());
    await userEvent.click(await screen.findByRole("button", { name: "사용 한도 저장 중…" }));
    await respond(errorResponse(500, "INTERNAL_ERROR"));
    expect(await within(limits()).findByRole("alert")).toHaveTextContent("오류 번호 req-1");
    expect(field("하루 자동 정리 횟수")).toHaveValue("5");
    expect(sent(calls, "PUT")).toHaveLength(1);
  });
});

describe("나가기", () => {
  const leave = () => userEvent.click(screen.getAllByRole("link", { name: "내 설정" })[0]!);

  it.each([
    ["ModelDock", () => userEvent.type(field("모델 이름"), "2")],
    ["한도", () => userEvent.type(field("하루 자동 정리 횟수"), "0")],
  ])("저장하지 않은 %s 입력이 있으면 묻는다", async (_, edit) => {
    await open();
    await edit();
    await leave();
    const dialog = await screen.findByRole("dialog", { name: "저장하지 않고 나갈까요?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "계속 작성" }));
    expect(await heading("연동과 한도 설정")).toBeInTheDocument();
    await leave();
    await userEvent.click(await screen.findByRole("button", { name: "나가기" }));
    await heading("내 설정");
  });

  it("고친 것이 없으면 묻지 않는다", async () => {
    await open();
    await userEvent.click(radio("새 키 입력"));
    await userEvent.click(radio("저장된 키 사용"));
    await leave();
    await heading("내 설정");
  });

  it("로그인이 끝나면 묻지 않고 입력을 버린다", async () => {
    const { router } = await open({ [PUT]: [() => errorResponse(401, "UNAUTHENTICATED")] });
    await userEvent.click(radio("새 키 입력"));
    await userEvent.type(keyInput(), `${KEY}{Enter}`);
    await screen.findByText("로그인이 끝났습니다. 다시 로그인해 주세요.");
    expect(router.state.location.search).toBe("?next=%2Fadmin%2Fintegrations");
    expect(document.documentElement.outerHTML).not.toContain(KEY);
  });
});
