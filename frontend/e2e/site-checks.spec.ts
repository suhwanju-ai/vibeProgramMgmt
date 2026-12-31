import {
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";

/*
 * 이슈 #26: 웹사이트 접속 점검. 화면과 실제 서버를 이어서 본다. 사이트의 답과 DNS는 server.py가 이름에 든 말로 정한다.
 * 주소 분류, 연결, 주기와 판단, 인터넷이 끊긴 경우는 backend/tests가 본다.
 */

const headers = { Origin: process.env.E2E_ORIGIN! };
const control = `http://127.0.0.1:${process.env.E2E_GITHUB_PORT}`;
/** server.py의 `fake_resolve`가 사내 주소로 답하는 IP */
const INTERNAL_IP = "192.168.0.10";
const ASK_ADMIN = "사내 주소라 점검하지 않습니다. 관리자에게 허용을 요청해 주세요.";
const CHANGED = "그사이 주소나 IP가 바뀌었습니다. 바뀐 값을 확인해 주세요.";

interface Member {
  context: BrowserContext;
  request: APIRequestContext;
}
interface Program {
  id: string;
  name: string;
  updated_at: string;
  website_url: string;
  site_check: { state: string; approval: object | null } | null;
}

let admin: APIRequestContext;
let contexts: BrowserContext[] = [];
let created: string[] = [];
let problems: string[] = [];
let serial = 0;
const unique = (kind: string) => `sc-${kind}-${Date.now().toString(36)}${++serial}`;
/** `kind`의 말로 답이 정해진다. 예: status-502, intranet, forbidden */
const siteUrl = (kind: string) => `http://${unique(kind)}.example/start`;

const heading = (page: Page, name: string, level = 1) =>
  page.getByRole("heading", { level, name, exact: true });
const button = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });
const link = (scope: Page | Locator, name: string | RegExp) =>
  scope.getByRole("link", { name, exact: true });
const region = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const menu = (page: Page) => page.getByRole("navigation", { name: "주 메뉴" });

async function post<T>(path: string, data: unknown): Promise<T> {
  const response = await fetch(`${control}${path}`, { method: "POST", body: JSON.stringify(data) });
  expect(response.ok).toBe(true);
  return (await response.json()) as T;
}
const checkSites = (programs: Program[], times = 1) =>
  post("/__site_check", { programs: programs.map(({ id }) => id), times });

/** `token`이 없으면 방문자다. */
async function openContext(browser: Browser, token?: string): Promise<BrowserContext> {
  const { baseURL, viewport } = test.info().project.use;
  const context = await browser.newContext({
    baseURL,
    viewport,
    extraHTTPHeaders: headers,
    locale: "ko-KR",
    storageState: { cookies: [], origins: [] },
  });
  if (token) await context.addCookies([{ name: "session", value: token, url: baseURL! }]);
  contexts.push(context);
  return context;
}

async function addMember(browser: Browser, kind: string): Promise<Member> {
  const name = unique(kind);
  const [member] = await post<{ token: string }[]>("/__members", [
    { email: `${name}@example.com`, name },
  ]);
  const context = await openContext(browser, member!.token);
  return { context, request: context.request };
}

/** 관리자를 새로 만들면 '마지막 관리자'를 보는 다른 시험이 깨진다. 이미 있는 관리자를 쓴다. */
async function openAdmin(browser: Browser): Promise<BrowserContext> {
  const { cookies } = await admin.storageState();
  return openContext(browser, cookies.find(({ name }) => name === "session")!.value);
}

async function openPage(context: BrowserContext, path: string): Promise<Page> {
  const page = await context.newPage();
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) problems.push(message.text());
  });
  await page.goto(path);
  return page;
}

async function register(request: APIRequestContext, website_url: string, data: object = {}) {
  const response = await request.post("/api/programs", {
    data: {
      name: unique("program"),
      type: "website",
      summary: "점검 시험",
      status: "operating",
      visibility: "members",
      website_url,
      ...data,
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  const program = (await response.json()) as Program;
  created.push(program.id);
  return program;
}

async function read(request: APIRequestContext, id: string) {
  const response = await request.get(`/api/programs/${id}`);
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()) as Program;
}

async function moveTo(request: APIRequestContext, id: string, website_url: string) {
  const { updated_at } = await read(request, id);
  const response = await request.patch(`/api/programs/${id}`, {
    data: { website_url, expected_updated_at: updated_at },
  });
  expect(response.status(), await response.text()).toBe(200);
}

const countDown = async (request: APIRequestContext) =>
  ((await (await request.get("/api/me/alerts")).json()) as { down_sites: number }).down_sites;
const totalOf = async (request: APIRequestContext, path: string) =>
  ((await (await request.get(path)).json()) as { total: number }).total;

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/** Tab으로만 옮겨 가 초점을 둔다. */
async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let presses = 0; presses < 80; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
}

/** 로그인은 IP마다 횟수 제한이 있어 파일마다 한 번만 한다. */
test.beforeAll(async ({ playwright }) => {
  admin = await playwright.request.newContext({
    baseURL: process.env.E2E_ORIGIN!,
    extraHTTPHeaders: headers,
    storageState: { cookies: [], origins: [] },
  });
  const login = await admin.post("/api/auth/login", {
    data: { email: process.env.E2E_ADMIN_EMAIL!, password: process.env.E2E_PASSWORD! },
  });
  expect(login.ok()).toBe(true);
});
test.afterAll(() => admin.dispose());

test.beforeEach(() => {
  problems = [];
});
test.afterEach(async () => {
  // 관리자의 건수는 전체를 세므로 남겨 두지 않는다.
  for (const id of created) await admin.delete(`/api/programs/${id}`);
  created = [];
  await Promise.all(contexts.map((context) => context.close()));
  contexts = [];
  expect(problems).toEqual([]);
  expect(await (await fetch(`${control}/__outside`)).json()).toEqual([]);
});

test("장애는 3번 실패한 뒤 메뉴, 목록, 상세에 나오고, 주소를 바꾸면 사라진다", async ({
  browser,
}) => {
  test.slow();
  const { context, request } = await addMember(browser, "owner");
  const broken = await register(request, siteUrl("status-502"));
  const fine = await register(request, siteUrl("fine"));
  const stopped = await register(request, siteUrl("status-503"), { status: "stopped" });
  const page = await openPage(context, `/programs/${broken.id}`);
  const panel = region(page, "자동 확인");
  await expect(panel).toContainText("점검 전");

  await checkSites([broken, fine, stopped], 2);
  expect(await countDown(request)).toBe(0);
  await checkSites([broken, fine, stopped]);
  expect(await countDown(request)).toBe(1);

  await page.goto("/my/programs");
  await expect(link(menu(page), "내 프로그램, 접속 장애 1건")).toBeVisible();
  const card = (program: Program) => page.getByRole("listitem").filter({ hasText: program.name });
  await expect(card(broken).getByText("접속 장애")).toBeVisible();
  await expect(card(fine)).not.toContainText("접속 장애");
  await expect(card(stopped)).not.toContainText("접속 장애");
  await expectNoHorizontalScroll(page);
  await tabTo(page, link(region(page, "확인할 일"), "접속 장애 1건"));
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/my\/programs\?attention=site_down$/);
  await expect(page.getByText("프로그램 1개", { exact: true })).toBeVisible();
  await tabTo(page, link(page, broken.name));
  await page.keyboard.press("Enter");

  await expect(heading(page, broken.name)).toBeVisible();
  const todo = region(page, "확인할 일");
  await expect(todo.getByRole("heading", { level: 3 })).toHaveText("접속 장애");
  await expect(todo).toContainText("사이트가 오류(502)로 답했습니다.");
  await expect(panel.getByText("장애", { exact: true })).toBeVisible();
  await expectNoHorizontalScroll(page);

  await moveTo(request, broken.id, siteUrl("moved"));
  await page.reload();
  await expect(panel).toContainText("점검 전");
  await expect(todo).toHaveCount(0);
  await expect(link(menu(page), "내 프로그램")).toBeVisible();
  await checkSites([broken]);
  await page.reload();
  await expect(panel.getByText("정상", { exact: true })).toBeVisible();

  await page.goto(`/programs/${stopped.id}`);
  await expect(panel).toContainText("점검 안 함'운영 중'일 때만 점검합니다.");
});

test("옮겨지는 주소는 정상이고 마지막 주소를 등록하라고 안내한다", async ({ browser }) => {
  const { context, request } = await addMember(browser, "owner");
  const program = await register(request, siteUrl("status-302"));
  await checkSites([program]);
  const page = await openPage(context, `/programs/${program.id}`);
  const panel = region(page, "자동 확인");
  await expect(panel.getByText("정상", { exact: true })).toBeVisible();
  await expect(panel).toContainText("마지막 주소를 등록해 주세요.");
  await page.goto(`/programs/${program.id}/edit`);
  await expect(page.getByRole("textbox", { name: "접속 주소" })).toHaveAccessibleDescription(
    /10분마다 이 주소가 열리는지 점검합니다/,
  );
});

test("다른 회원과 방문자에게는 장애가 드러나지 않는다", async ({ browser }) => {
  const owner = await addMember(browser, "owner");
  const other = await addMember(browser, "other");
  const program = await register(owner.request, siteUrl("status-500"), { visibility: "public" });
  await checkSites([program], 3);
  expect(await countDown(owner.request)).toBe(1);
  expect(await countDown(other.request)).toBe(0);

  for (const context of [other.context, await openContext(browser)]) {
    expect((await read(context.request, program.id)).site_check).toBeNull();
    expect(await totalOf(context.request, "/api/programs?attention=site_down")).toBe(0);
    const page = await openPage(context, `/programs/${program.id}`);
    await expect(heading(page, program.name)).toBeVisible();
    for (const name of ["확인할 일", "자동 확인"]) {
      await expect(page.getByRole("heading", { name })).toHaveCount(0);
    }
    // 홈은 조건을 읽지 않으므로 장애가 있는지 알 수 없다.
    await page.goto(`/?q=${program.name}&attention=site_down`);
    await expect(link(page, program.name)).toBeVisible();
    await expect(page.getByText("접속 장애")).toHaveCount(0);
  }
});

test("관리자는 허용 대기를 모아 보고 키보드로 허용하고 취소한다", async ({ browser }) => {
  test.slow();
  const owner = await addMember(browser, "owner");
  const website = siteUrl("intranet");
  const program = await register(owner.request, website);
  const forbidden = await register(owner.request, siteUrl("forbidden"));
  await checkSites([program, forbidden]);

  // 소유자에게는 IP도 버튼도 없고, 허용 대기 조건도 없다.
  const ownerPage = await openPage(owner.context, `/programs/${program.id}`);
  const ownerPanel = region(ownerPage, "자동 확인");
  await expect(ownerPanel).toContainText(ASK_ADMIN);
  await expect(ownerPanel.getByRole("button")).toHaveCount(0);
  expect((await read(owner.request, program.id)).site_check!.approval).toBeNull();
  expect(await ownerPage.content()).not.toContain(INTERNAL_IP);
  await ownerPage.goto("/my/programs?attention=site_blocked");
  await expect(ownerPage.getByText("프로그램 2개", { exact: true })).toBeVisible();

  const context = await openAdmin(browser);
  const downBefore = await countDown(context.request);
  const waiting = await totalOf(context.request, "/api/programs?attention=site_blocked");
  const page = await openPage(context, "/admin/programs");
  await tabTo(page, link(region(page, "확인할 일"), `점검 허용 대기 ${waiting}건`));
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/admin\/programs\?attention=site_blocked$/);
  await expect(link(page, program.name)).toBeVisible();
  await expect(link(page, forbidden.name)).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await link(page, program.name).click();

  const panel = region(page, "자동 확인");
  await expect(panel).toContainText(`IP ${INTERNAL_IP}`);
  await tabTo(page, button(panel, "이 주소 점검 허용"));
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "이 사내 주소를 점검할까요?" });
  await expect(button(dialog, "취소")).toBeFocused();
  await expect(dialog).toContainText(website);
  await expect(dialog).toContainText(INTERNAL_IP);
  await expectNoHorizontalScroll(page);
  await tabTo(page, button(dialog, "점검 허용"));
  await page.keyboard.press("Enter");
  await expect(panel.getByText("점검을 허용했습니다.")).toBeVisible();
  await expect(heading(page, "자동 확인", 2)).toBeFocused();
  await expect(panel).toContainText("점검 전");
  await expect(panel).toContainText(`사내 주소 점검 허용됨 · ${INTERNAL_IP}`);

  await checkSites([program]);
  await ownerPage.goto(`/programs/${program.id}`);
  await expect(ownerPanel.getByText("정상", { exact: true })).toBeVisible();
  await expect(ownerPanel).not.toContainText(INTERNAL_IP);
  await expect(ownerPanel.getByRole("button")).toHaveCount(0);

  await page.reload();
  await expect(panel.getByText("정상", { exact: true })).toBeVisible();
  await tabTo(page, button(panel, "허용 취소"));
  await page.keyboard.press("Enter");
  await expect(panel.getByText("허용을 취소했습니다.")).toBeVisible();
  await expect(heading(page, "자동 확인", 2)).toBeFocused();
  await expect(button(panel, "허용 취소")).toHaveCount(0);
  await checkSites([program]);
  await page.reload();
  await expect(button(panel, "이 주소 점검 허용")).toBeVisible();
  // 허용 대기는 장애가 아니다.
  expect(await countDown(context.request)).toBe(downBefore);

  await page.goto(`/programs/${forbidden.id}`);
  await expect(panel).toContainText("점검할 수 없는 주소입니다.");
  await expect(panel.getByRole("button")).toHaveCount(0);
});

test("허용 창을 연 사이에 주소가 바뀌면 허용하지 않고 바뀐 값을 보인다", async ({ browser }) => {
  const owner = await addMember(browser, "owner");
  const program = await register(owner.request, siteUrl("intranet"));
  await checkSites([program]);
  const page = await openPage(await openAdmin(browser), `/programs/${program.id}`);
  const panel = region(page, "자동 확인");
  await button(panel, "이 주소 점검 허용").click();

  // 서버가 받는 가장 긴 주소로 바꾼다.
  const start = siteUrl("intranet");
  const longest = start + "a".repeat(2048 - start.length);
  await moveTo(owner.request, program.id, longest);
  await checkSites([program]);
  await button(page, "점검 허용").click();
  await expect(panel.getByText(CHANGED)).toBeVisible();
  await expect(panel.getByRole("status").filter({ hasText: CHANGED })).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect((await read(admin, program.id)).site_check).toMatchObject({
    state: "blocked",
    approval: { approved: false, website_url: longest },
  });

  await button(panel, "이 주소 점검 허용").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(longest);
  await expectNoHorizontalScroll(page);
  expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
  await page.keyboard.press("Escape");
  await expect(button(panel, "이 주소 점검 허용")).toBeFocused();
});

test("관리자는 전체 장애를 프로그램 관리에서 세고 목록의 수와 같다", async ({ browser }) => {
  const owner = await addMember(browser, "owner");
  const program = await register(owner.request, siteUrl("status-404"));
  await checkSites([program], 3);
  const context = await openAdmin(browser);
  const count = await countDown(context.request);
  expect(count).toBeGreaterThan(0);
  const page = await openPage(context, "/admin/programs");
  await expect(
    menu(page).getByRole(page.viewportSize()!.width < 768 ? "button" : "link", {
      name: `접속 장애 ${count}건`,
    }),
  ).toBeVisible();
  await link(region(page, "확인할 일"), `접속 장애 ${count}건`).click();
  await expect(page.getByText(`프로그램 ${count}개`, { exact: true })).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: program.name });
  await expect(row.getByText("접속 장애")).toBeVisible();
  await expectNoHorizontalScroll(page);
});
