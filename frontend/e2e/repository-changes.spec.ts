import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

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
 * 이슈 #30: 저장소 변경 알림. 화면, 실제 서버, 가짜 GitHub를 이어서 본다.
 * 주기, 시간당 한도, 다시 시작과 종료, 요청하는 사이의 경쟁은 backend/tests/test_repo_checks.py가 본다.
 */

const headers = { Origin: process.env.E2E_ORIGIN! };
const control = `http://127.0.0.1:${process.env.E2E_GITHUB_PORT}`;
/** server.py의 `FakeGithub`에 있는 값 */
const OWNER_TOKEN = "github_pat_e2e_owner_0123456789";
const COMMIT_TEXTS = ["e2e-commit-text", "e2e-commit-author@example.net"];
const DAY = 24 * 60 * 60 * 1000;

const DISMISSED = "이번 변경을 넘겼습니다. 저장소가 또 바뀌면 다시 알립니다.";
const ALLOW = "저장소 변경을 확인할 때도 이 토큰 쓰기";

interface Member {
  id: string;
  context: BrowserContext;
  request: APIRequestContext;
}
interface Check {
  state: string;
  changed_at: string | null;
  checked_at: string | null;
  error_code: string | null;
}
interface Program {
  id: string;
  name: string;
  summary: string;
  updated_at: string;
  repository_check: Check | null;
}
interface Read {
  path: string;
  authorization: string | null;
}
type Rows = Record<string, Record<string, string | null>[]>;

let admin: APIRequestContext;
let contexts: BrowserContext[] = [];
let problems: string[] = [];
let modelDock: Server | undefined;
/** 가짜 ModelDock이 받은 요청의 수 */
let modelRequests = 0;
let serial = 0;
const unique = (kind: string) => `rc-${kind}-${Date.now().toString(36)}${++serial}`;
const urlOf = (repo: string) => `https://github.com/example/${repo}`;

const heading = (page: Page, name: string, level = 1) =>
  page.getByRole("heading", { level, name, exact: true });
const button = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });
const link = (scope: Page | Locator, name: string) =>
  scope.getByRole("link", { name, exact: true });
const region = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const menu = (page: Page) => page.getByRole("navigation", { name: "주 메뉴" });
const notice = (page: Page, text: string) => page.getByText(text, { exact: true });

async function post<T>(path: string, data: unknown): Promise<T> {
  const response = await fetch(`${control}${path}`, { method: "POST", body: JSON.stringify(data) });
  expect(response.ok).toBe(true);
  return (await response.json()) as T;
}
const readControl = async <T>(path: string) =>
  (await (await fetch(`${control}${path}`)).json()) as T;

const pushCommit = (repo: string) => post<{ sha: string }>("/__commit", { repo });
/** 하루가 지난 것으로 하고 확인한다. */
const checkNextDay = (...programs: string[]) => post("/__check", { programs });
/** 시각을 바꾸지 않고, 때가 된 것만 확인한다. */
const checkDue = (...programs: string[]) => post("/__check", { programs, wait: false });
const receivedBy = (repo: string) => readControl<Read[]>(`/__received/${repo}`);
const checksOf = async (repo: string) =>
  (await receivedBy(repo)).filter(({ path }) => path === "commits");
const storedCheck = (id: string) =>
  readControl<Record<string, string | null> | null>(`/__checks/${id}`);
const readRows = () => readControl<Rows>("/__rows");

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

async function addMembers(browser: Browser, ...kinds: string[]): Promise<Member[]> {
  const people = kinds.map((kind) => {
    const name = unique(kind);
    return { email: `${name}@example.com`, name };
  });
  const created = await post<{ id: string; token: string }[]>("/__members", people);
  return Promise.all(
    created.map(async ({ id, token }) => {
      const context = await openContext(browser, token);
      return { id, context, request: context.request };
    }),
  );
}

/** 관리자를 새로 만들면 '마지막 관리자'를 보는 다른 시험이 깨진다. 이미 있는 관리자를 쓴다. */
async function openAdmin(browser: Browser) {
  const { cookies } = await admin.storageState();
  const context = await openContext(browser, cookies.find(({ name }) => name === "session")!.value);
  return { context, request: context.request };
}

async function openPage(context: BrowserContext, path: string): Promise<Page> {
  const page = await context.newPage();
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) problems.push(message.text());
  });
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith("http") && url.origin !== process.env.E2E_ORIGIN) {
      problems.push(`바깥 요청: ${url.origin}`);
    }
  });
  await page.goto(path);
  return page;
}

async function register(request: APIRequestContext, repo: string, data: object = {}) {
  const response = await request.post("/api/programs", {
    data: {
      name: unique("program"),
      type: "local",
      summary: "지금 소개",
      status: "operating",
      visibility: "members",
      github_url: urlOf(repo),
      ...data,
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as Program;
}

async function read(request: APIRequestContext, id: string) {
  const response = await request.get(`/api/programs/${id}`);
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()) as Program;
}
const stateOf = async (request: APIRequestContext, id: string) =>
  (await read(request, id)).repository_check?.state;
const countOf = async (request: APIRequestContext) =>
  ((await (await request.get("/api/me/alerts")).json()) as { changed_repositories: number })
    .changed_repositories;

/** 기준을 정한 뒤 새 커밋을 알아차린 프로그램 */
async function registerChanged(request: APIRequestContext, repo: string, data: object = {}) {
  const program = await register(request, repo, data);
  await checkNextDay(program.id);
  await pushCommit(repo);
  await checkNextDay(program.id);
  expect(await stateOf(request, program.id)).toBe("changed");
  return program;
}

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

/** 등록하고 정리하는 시험만 쓴다. 모델 서버의 설정은 하나이므로 끝나면 되돌린다. */
async function startModelDock(summary: string) {
  modelDock = createServer((request, response) => {
    modelRequests += 1;
    request.resume();
    request.on("end", () => {
      const answer = {
        summary,
        description: null,
        features: [],
        tech_stack: [],
        install_guide: null,
        tags: [],
        program_type: "local",
      };
      const message = { role: "assistant", content: JSON.stringify(answer) };
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ choices: [{ index: 0, finish_reason: "stop", message }] }));
    });
  });
  await new Promise<void>((resolve) => modelDock!.listen(0, "127.0.0.1", resolve));
  const { port } = modelDock.address() as AddressInfo;
  await configure({ base_url: `http://127.0.0.1:${port}`, model: "e2e-model" });
}
async function configure(server: object) {
  const response = await admin.put("/api/admin/integrations", {
    data: {
      modeldock: { ...server, timeout_seconds: 120, max_input_chars: 24_000 },
      limits: { import_daily_limit: 1000, storage_user_quota_bytes: 2 * 1024 ** 3 },
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

/** 정리를 끝내고 작업 ID를 준다. */
async function runImport(request: APIRequestContext, data: object): Promise<string> {
  const started = await request.post("/api/imports", { data });
  expect(started.status(), await started.text()).toBe(202);
  const { id } = (await started.json()) as { id: string };
  await expect
    .poll(async () => {
      const job = await (await request.get(`/api/imports/${id}`)).json();
      return (job as { status: string }).status;
    })
    .toBe("succeeded");
  return id;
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
  modelRequests = 0;
});
test.afterEach(async () => {
  if (modelDock) {
    await configure({ base_url: null, model: null });
    await new Promise((resolve) => modelDock!.close(resolve));
    modelDock = undefined;
  }
  await Promise.all(contexts.map((context) => context.close()));
  contexts = [];
  expect(problems).toEqual([]);
  // 서버도 이 컴퓨터 밖으로 연결하지 않았다.
  expect(await readControl<string[]>("/__outside")).toEqual([]);
});

test("새 커밋은 다음 확인 뒤에 메뉴, 목록, 상세에 나오고, 키보드로 넘기면 사라진다", async ({
  browser,
}) => {
  test.slow();
  const [owner] = await addMembers(browser, "owner");
  const { context, request } = owner!;
  const [repo, quiet] = [unique("moving"), unique("quiet")];
  const program = await register(request, repo);
  const other = await register(request, quiet);
  expect((await read(request, program.id)).repository_check).toMatchObject({ state: "pending" });

  // 처음 확인한 커밋이 기준이다. 이미 있던 프로그램에 알림이 생기지 않는다.
  const before = await readRows();
  const me = await (await request.get("/api/me")).json();
  await checkDue(program.id, other.id);
  const page = await openPage(context, `/programs/${program.id}`);
  await expect(region(page, "자동 확인")).toContainText("변경 없음");
  await expect(heading(page, "확인할 일", 2)).toHaveCount(0);
  await expect(link(menu(page), "내 프로그램")).toBeVisible();

  // 커밋이 생겨도 다음 확인 전에는 묻지 않는다.
  await pushCommit(repo);
  await checkDue(program.id, other.id);
  expect(await checksOf(repo)).toHaveLength(1);
  expect(await countOf(request)).toBe(0);
  await checkNextDay(program.id, other.id);
  expect(await checksOf(repo)).toHaveLength(2);

  await page.goto("/my/programs");
  await expect(link(menu(page), "내 프로그램, 저장소 변경 1건")).toBeVisible();
  const card = page.getByRole("listitem").filter({ hasText: program.name });
  await expect(card.getByText("저장소 변경됨")).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: other.name })).not.toContainText(
    "저장소 변경됨",
  );
  await expectNoHorizontalScroll(page);
  await tabTo(page, link(region(page, "확인할 일"), "저장소 변경 1건"));
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/my\/programs\?attention=repository_changed$/);
  await expect(link(page, other.name)).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await tabTo(page, link(page, program.name));
  await page.keyboard.press("Enter");

  await expect(heading(page, program.name)).toBeVisible();
  const todo = region(page, "확인할 일");
  await expect(todo).toContainText("GitHub 저장소에 새 커밋이 있습니다.");
  await expect(region(page, "자동 확인")).toContainText("변경됨");
  await expect(link(todo, "다시 정리")).toHaveAttribute("href", `/programs/${program.id}/reimport`);
  await expectNoHorizontalScroll(page);
  for (const text of COMMIT_TEXTS) await expect(page.getByText(text)).toHaveCount(0);

  await tabTo(page, button(todo, "이번 변경 넘기기"));
  await page.keyboard.press("Enter");
  await expect(notice(page, DISMISSED)).toBeFocused();
  await expect(todo).toHaveCount(0);
  await expect(region(page, "자동 확인")).toContainText("변경 없음");
  await expect(link(menu(page), "내 프로그램")).toBeVisible();
  expect(await countOf(request)).toBe(0);

  // 확인과 넘기기는 프로그램, 하루 횟수를 바꾸지 않는다 (R-3).
  expect(await readRows()).toEqual(before);
  expect(await (await request.get("/api/me")).json()).toEqual(me);
  expect(modelRequests).toBe(0);
  const paths = new Set((await receivedBy(repo)).map(({ path }) => path));
  expect([...paths]).toEqual(["commits"]);
  // 넘긴 커밋은 다시 알리지 않고, 그 뒤의 커밋은 알린다.
  await checkNextDay(program.id);
  expect(await stateOf(request, program.id)).toBe("unchanged");
  await pushCommit(repo);
  await checkNextDay(program.id);
  await page.reload();
  await expect(region(page, "확인할 일")).toBeVisible();
  const stored = JSON.stringify(await storedCheck(program.id));
  for (const text of COMMIT_TEXTS) expect(stored).not.toContain(text);
});

test("화면을 연 사이에 포털이 알아차린 변경은 넘겨지지 않는다", async ({ browser }) => {
  const [owner] = await addMembers(browser, "owner");
  const { context, request } = owner!;
  const repo = unique("racing");
  const program = await registerChanged(request, repo);
  const page = await openPage(context, `/programs/${program.id}`);
  const dismiss = button(region(page, "확인할 일"), "이번 변경 넘기기");
  await expect(dismiss).toBeVisible();

  await pushCommit(repo);
  await checkNextDay(program.id);
  await dismiss.click();
  await expect(
    notice(page, "그사이 저장소가 또 바뀌었습니다. 확인한 뒤 다시 눌러 주세요."),
  ).toBeFocused();
  expect(await stateOf(request, program.id)).toBe("changed");
  await expect(link(menu(page), "내 프로그램, 저장소 변경 1건")).toBeVisible();
  await dismiss.click();
  await expect(notice(page, DISMISSED)).toBeFocused();
  expect(await stateOf(request, program.id)).toBe("unchanged");
});

test("소유자가 아닌 관리자는 볼 수만 있고, 다른 사람에게는 드러나지 않는다", async ({
  browser,
}) => {
  test.slow();
  const [owner, other] = await addMembers(browser, "owner", "other");
  const manager = await openAdmin(browser);
  const visitor = await openContext(browser);
  const program = await registerChanged(owner!.request, unique("hidden"), {
    visibility: "public",
  });
  const path = `/programs/${program.id}`;

  const adminPage = await openPage(manager.context, path);
  const todo = region(adminPage, "확인할 일");
  await expect(todo).toContainText("소유자에게도 알림이 표시됩니다.");
  await expect(link(todo, "다시 정리")).toBeVisible();
  await expect(button(adminPage, "이번 변경 넘기기")).toHaveCount(0);
  await expect(region(adminPage, "자동 확인")).toContainText("변경됨");
  await expectNoHorizontalScroll(adminPage);
  const { changed_at } = (await read(manager.request, program.id)).repository_check!;
  const dismiss = (request: APIRequestContext) =>
    request.post(`/api${path}/repository-check/dismiss`, { data: { changed_at } });
  expect((await dismiss(manager.request)).status()).toBe(403);
  expect((await dismiss(other!.request)).status()).toBe(403);
  expect((await dismiss(visitor.request)).status()).toBe(401);
  expect(await stateOf(owner!.request, program.id)).toBe("changed");
  // 관리자의 건수도 본인 것만 센다.
  expect(await countOf(manager.request)).toBe(0);
  expect(await countOf(owner!.request)).toBe(1);

  for (const context of [other!.context, visitor]) {
    const page = await openPage(context, path);
    await expect(heading(page, program.name)).toBeVisible();
    for (const name of ["확인할 일", "자동 확인"]) {
      await expect(page.getByText(name, { exact: true })).toHaveCount(0);
    }
    expect((await read(context.request, program.id)).repository_check).toBeNull();
    const found = async (query: string) =>
      (await (await context.request.get(`/api/programs?q=${program.name}${query}`)).json()) as {
        total: number;
        items: { alerts: unknown }[];
      };
    const listed = await found("");
    expect(listed.items.map(({ alerts }) => alerts)).toEqual([null]);
    expect(await found("&attention=repository_changed")).toMatchObject({ total: 0, items: [] });
    // 전체 목록은 이 조건을 모르는 것으로 본다.
    await page.goto(`/?q=${program.name}&attention=repository_changed`);
    await expect(link(page, program.name)).toBeVisible();
    await expect(page.getByText("저장소 변경됨")).toHaveCount(0);
  }
});

test("알림에서 다시 정리해 고른 항목만 바꾸면 사라지고, 정리한 뒤의 커밋은 다시 알린다", async ({
  browser,
}) => {
  test.slow();
  const [owner] = await addMembers(browser, "owner");
  const { context, request } = owner!;
  const repo = unique("tidy");
  const program = await registerChanged(request, repo);
  await startModelDock("새 소개");
  expect(modelRequests).toBe(0);
  const page = await openPage(context, `/programs/${program.id}`);
  const todo = region(page, "확인할 일");
  const compared = page.getByRole("heading", { level: 2, name: /^달라진 항목/ });
  const summary = page.getByRole("checkbox", { name: "한 줄 소개 바꾸기" });

  await tabTo(page, link(todo, "다시 정리"));
  await page.keyboard.press("Enter");
  await expect(heading(page, "다시 정리")).toBeFocused();
  await tabTo(page, button(page, "정리 시작"));
  await page.keyboard.press("Enter");
  await expect(compared).toBeFocused();
  const stale = page.url();
  await expectNoHorizontalScroll(page);
  // 정리만으로는 알림도 프로그램도 그대로다.
  expect(await stateOf(request, program.id)).toBe("changed");
  expect((await read(request, program.id)).summary).toBe("지금 소개");

  // 비교하는 사이에 포털이 알아차린 커밋은 적용해도 남는다.
  await pushCommit(repo);
  await checkNextDay(program.id);
  const before = (await readRows()).programs!.find(({ id }) => id === program.id)!;
  await summary.check();
  await button(page, "고른 항목 적용").click();
  await expect(notice(page, "고른 항목 1개를 적용했습니다.")).toBeVisible();
  const after = (await readRows()).programs!.find(({ id }) => id === program.id)!;
  const changed = Object.keys(after).filter((column) => after[column] !== before[column]);
  expect(changed.sort()).toEqual(["summary", "updated_at"]);
  expect(await stateOf(request, program.id)).toBe("changed");
  // 옛 비교에서는 보지 못한 변경을 넘기게 하지 않는다.
  await page.goto(stale);
  await expect(compared).toBeVisible();
  await expect(button(page, "이번 변경 넘기기")).toHaveCount(0);

  // 다시 정리해 적용하면 사라진다.
  await page.goto(`/programs/${program.id}/reimport`);
  await button(page, "정리 시작").click();
  await expect(compared).toBeFocused();
  await page.getByRole("checkbox", { name: "이름 바꾸기" }).check();
  await button(page, "고른 항목 적용").click();
  await expect(notice(page, "고른 항목 1개를 적용했습니다.")).toBeVisible();
  expect(await stateOf(request, program.id)).not.toBe("changed");
  await page.goto(`/programs/${program.id}`);
  await expect(heading(page, repo)).toBeVisible();
  await expect(todo).toHaveCount(0);
  await expect(link(menu(page), "내 프로그램")).toBeVisible();
  await checkNextDay(program.id);
  expect(await stateOf(request, program.id)).toBe("unchanged");

  await pushCommit(repo);
  await checkNextDay(program.id);
  expect(await stateOf(request, program.id)).toBe("changed");
});

test("달라진 항목이 없으면 비교 화면에서 바로 넘긴다", async ({ browser }) => {
  test.slow();
  const [owner] = await addMembers(browser, "owner");
  const { context, request } = owner!;
  // bare: 저장소에 설명, 언어, 릴리스가 없어 정리한 값이 등록한 값과 같다.
  const repo = unique("bare");
  await startModelDock("지금 소개");
  const program = await registerChanged(request, repo, { name: repo });
  const page = await openPage(context, `/programs/${program.id}/reimport`);
  const patches: string[] = [];
  page.on("request", (sent) => {
    if (sent.method() === "PATCH") patches.push(sent.url());
  });
  await button(page, "정리 시작").click();
  await expect(
    page.getByText("저장소는 바뀌었지만 프로그램 정보에서 달라진 것은 없습니다."),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);
  await tabTo(page, button(page, "이번 변경 넘기기"));
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/programs/${program.id}$`));
  await expect(notice(page, DISMISSED)).toBeVisible();
  await expect(heading(page, "확인할 일", 2)).toHaveCount(0);
  expect(patches).toEqual([]);
  expect(await stateOf(request, program.id)).toBe("unchanged");
});

test("자동 정리로 등록하면 읽은 커밋이 기준이고, 첫 확인은 하루 뒤다", async ({ browser }) => {
  test.slow();
  const [owner] = await addMembers(browser, "owner");
  const { request } = owner!;
  const repo = unique("imported");
  await startModelDock("새 소개");
  const import_job_id = await runImport(request, { github_url: urlOf(repo) });
  // 정리한 뒤 등록하기 전에 생긴 커밋도 다음 확인에서 알린다.
  await pushCommit(repo);
  const program = await register(request, repo, { import_job_id });
  expect(await stateOf(request, program.id)).toBe("pending");
  const next = Date.parse(`${(await storedCheck(program.id))!.next_check_at!.replace(" ", "T")}Z`);
  expect(next - Date.now()).toBeGreaterThan(DAY - 60_000);
  await checkDue(program.id);
  expect(await checksOf(repo)).toEqual([]);
  await checkNextDay(program.id);
  expect(await stateOf(request, program.id)).toBe("changed");
});

test("토큰은 허용한 동안에만 본인의 저장소에 쓰이고, 허용하면 바로 다시 확인한다", async ({
  browser,
}) => {
  test.slow();
  const [owner, other] = await addMembers(browser, "owner", "other");
  const { context, request } = owner!;
  // restricted: 소유자의 토큰으로만 보인다.
  const [repo, theirs] = [unique("restricted"), unique("restricted")];
  const program = await register(request, repo);
  const foreign = await register(other!.request, theirs);
  const both = [program.id, foreign.id];
  const saved = await request.put("/api/me/github-token", { data: { token: OWNER_TOKEN } });
  expect(await saved.json()).toMatchObject({ allow_background_check: false });
  await checkDue(...both);
  expect(await checksOf(repo)).toMatchObject([{ authorization: null }]);

  const page = await openPage(context, `/programs/${program.id}`);
  const checks = region(page, "자동 확인");
  await expect(checks).toContainText("확인하지 못함");
  await expect(checks).toContainText("저장소를 찾을 수 없습니다.");
  await expectNoHorizontalScroll(page);
  await tabTo(page, link(checks, "내 설정에서 토큰 확인"));
  await page.keyboard.press("Enter");
  const allow = page.getByRole("checkbox", { name: ALLOW });
  await expect(allow).not.toBeChecked();
  await tabTo(page, allow);
  await page.keyboard.press("Space");
  await expect(page.getByText(/^허용했습니다\. 내 프로그램의 저장소를 곧 확인합니다\./)).toBeVisible();
  await expect(allow).toBeChecked();
  await expect(allow).toBeFocused();
  await expectNoHorizontalScroll(page);

  // 결과가 나오기 전에는 이전 오류를 보이지 않는다.
  await page.goto(`/programs/${program.id}`);
  await expect(checks).toContainText("확인 전");
  await expect(checks).toContainText("아직 확인하지 않았습니다.");
  // 하루를 기다리지 않는다. 다른 회원의 것은 때가 되지 않았다.
  await checkDue(...both);
  expect((await checksOf(repo)).map(({ authorization }) => authorization)).toEqual([
    null,
    `Bearer ${OWNER_TOKEN}`,
  ]);
  expect(await checksOf(theirs)).toMatchObject([{ authorization: null }]);
  await page.reload();
  await expect(checks).toContainText("변경 없음");
  // 때가 되어도 다른 회원의 프로그램에는 쓰지 않는다.
  await checkNextDay(foreign.id);
  expect((await checksOf(theirs)).map(({ authorization }) => authorization)).toEqual([null, null]);
  expect(await stateOf(other!.request, foreign.id)).toBe("unavailable");

  await page.goto("/my/settings");
  await tabTo(page, allow);
  await page.keyboard.press("Space");
  await expect(notice(page, "저장소 확인에 이 토큰을 쓰지 않습니다.")).toBeVisible();
  await expect(allow).not.toBeChecked();
  await checkNextDay(program.id);
  expect((await checksOf(repo)).at(-1)).toMatchObject({ authorization: null });

  // 다시 허용한 뒤 토큰을 지워도 쓰이지 않는다.
  await allow.press("Space");
  await expect(allow).toBeChecked();
  await expect(page.getByText(/^허용했습니다\./)).toBeVisible();
  await button(page, "토큰 삭제").click();
  const dialog = page.getByRole("dialog", { name: "토큰을 삭제할까요?" });
  await expect(dialog).toContainText("비공개 저장소의 변경도 확인할 수 없게 됩니다.");
  await button(dialog, "토큰 삭제").click();
  await expect(allow).toHaveCount(0);
  await checkNextDay(program.id);
  expect((await checksOf(repo)).at(-1)).toMatchObject({ authorization: null });
  expect(
    (await checksOf(repo)).filter(({ authorization }) => authorization !== null),
  ).toHaveLength(1);
});

test("관리자가 바꾼 주소에는 소유자의 토큰을 쓰지 않고, 소유자가 다시 저장해야 쓴다", async ({
  browser,
}) => {
  test.slow();
  const [owner] = await addMembers(browser, "owner");
  const { id: ownerId, context, request } = owner!;
  const manager = await openAdmin(browser);
  const repos = ["first", "second", "third", "fourth"].map((kind) => unique(`restricted-${kind}`));
  const [first, second, third, fourth] = repos as [string, string, string, string];
  const tokensOf = async (repo: string) =>
    (await checksOf(repo)).map(({ authorization }) => authorization);
  const savedBy = async (id: string) =>
    (await readRows()).programs!.find((program) => program.id === id)!.github_url_saved_by;
  const changeUrl = async (id: string, repo: string) => {
    const { updated_at } = await read(manager.request, id);
    const response = await manager.request.patch(`/api/programs/${id}`, {
      data: { github_url: urlOf(repo), expected_updated_at: updated_at },
    });
    expect(response.status(), await response.text()).toBe(200);
  };

  const program = await register(request, first);
  await request.put("/api/me/github-token", { data: { token: OWNER_TOKEN } });
  await request.patch("/api/me/github-token", { data: { allow_background_check: true } });
  await checkDue(program.id);
  expect(await tokensOf(first)).toEqual([`Bearer ${OWNER_TOKEN}`]);
  expect(await stateOf(request, program.id)).toBe("unchanged");

  // 관리자가 화면에서 주소를 바꾼다.
  const adminPage = await openPage(manager.context, `/programs/${program.id}/edit`);
  await adminPage.getByLabel("GitHub 주소").fill(urlOf(second));
  await button(adminPage, "저장").click();
  await expect(heading(adminPage, program.name)).toBeVisible();
  await checkDue(program.id);
  expect(await tokensOf(second)).toEqual([null]);
  await adminPage.reload();
  const reason = "소유자가 저장한 주소인지 확인되지 않아 소유자의 토큰을 쓰지 않았습니다.";
  await expect(region(adminPage, "자동 확인")).toContainText(reason);
  await expect(button(adminPage, "주소 다시 저장")).toHaveCount(0);

  const page = await openPage(context, `/programs/${program.id}`);
  const checks = region(page, "자동 확인");
  const save = button(checks, "주소 다시 저장");
  const patches: { status: number; body: Record<string, unknown> }[] = [];
  page.on("response", (response) => {
    const sent = response.request();
    if (sent.method() !== "PATCH") return;
    const body = sent.postDataJSON() as Record<string, unknown>;
    patches.push({ status: response.status(), body });
  });
  await expect(checks).toContainText(reason);
  await expect(checks).toContainText(`지금 주소: ${urlOf(second)}`);
  await expect(checks).toContainText(
    "다시 저장하면 이 주소를 확인할 때 내 GitHub 토큰을 씁니다.",
  );
  await expectNoHorizontalScroll(page);

  // 누르기 전에 주소가 또 바뀌었다. 보지 못한 주소를 확인한 것이 되지 않는다.
  await changeUrl(program.id, third);
  await checkDue(program.id);
  await tabTo(page, save);
  await page.keyboard.press("Enter");
  await expect(
    notice(page, "그사이 프로그램이 바뀌었습니다. 주소를 확인한 뒤 다시 눌러 주세요."),
  ).toBeFocused();
  await expect(checks).toContainText(`지금 주소: ${urlOf(third)}`);
  await expect(checks).not.toContainText(urlOf(second));
  await expectNoHorizontalScroll(page);
  expect(await savedBy(program.id)).not.toBe(ownerId);

  // 새 주소를 아직 확인하지 않았으면 물을 것이 없다.
  await changeUrl(program.id, fourth);
  await save.click();
  await expect(
    notice(page, "그사이 프로그램이 바뀌어 최신 내용을 불러왔습니다."),
  ).toBeFocused();
  await expect(checks).toContainText("확인 전");
  await expect(save).toHaveCount(0);
  await checkNextDay(program.id);
  expect(await savedBy(program.id)).not.toBe(ownerId);
  for (const repo of [second, third, fourth]) {
    const tokens = await tokensOf(repo);
    expect(tokens.length).toBeGreaterThan(0);
    expect(tokens.filter((token) => token !== null)).toEqual([]);
  }

  // 소유자가 보인 주소를 다시 저장하면 하루를 기다리지 않고 토큰으로 확인한다.
  await page.reload();
  await expect(checks).toContainText(`지금 주소: ${urlOf(fourth)}`);
  const { updated_at } = await read(request, program.id);
  await tabTo(page, save);
  await page.keyboard.press("Enter");
  await expect(
    notice(page, "주소를 저장했습니다. 저장소를 곧 확인합니다. 결과는 이 화면을 다시 열면 보입니다."),
  ).toBeFocused();
  await expect(save).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  expect(patches.map(({ status }) => status)).toEqual([409, 409, 200]);
  expect(patches[2]!.body).toEqual({
    github_url: urlOf(fourth),
    expected_updated_at: updated_at,
  });
  expect(await savedBy(program.id)).toBe(ownerId);
  expect((await read(request, program.id)).updated_at).toBe(updated_at);
  await checkDue(program.id);
  expect((await tokensOf(fourth)).at(-1)).toBe(`Bearer ${OWNER_TOKEN}`);
  await page.reload();
  await expect(checks).toContainText("변경 없음");
  await expect(save).toHaveCount(0);
  // 거쳐 간 주소에는 끝까지 쓰이지 않았다.
  for (const repo of [second, third]) expect(new Set(await tokensOf(repo))).toEqual(new Set([null]));
});

test("관리자의 메뉴가 99+여도 한 줄이고 숫자가 다른 메뉴를 가리지 않는다", async ({
  browser,
}, testInfo) => {
  test.skip(testInfo.project.name !== "360px", "아래쪽 탭은 좁은 화면에만 있다");
  const { context } = await openAdmin(browser);
  await context.route("**/api/me/alerts", (route) =>
    route.fulfill({ json: { changed_repositories: 120, down_sites: 130 } }),
  );
  await context.route("**/api/feedback?**", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), total: 140 } });
  });
  for (const path of ["/my/programs", "/admin/programs"]) {
    const page = await openPage(context, path);
    await expect(menu(page).getByText("99+").first()).toBeVisible();
    await expect(link(menu(page), "내 프로그램, 저장소 변경 120건")).toBeVisible();
    const tabs = await menu(page)
      .locator(":scope > ul > li")
      .evaluateAll((items) =>
        items.map((item) => {
          const tab = item.querySelector("a, button")!;
          const box = item.getBoundingClientRect();
          const badge = tab.querySelector(".rounded-full")?.getBoundingClientRect();
          const text = document.createRange();
          text.selectNodeContents([...tab.childNodes].findLast((node) => node.nodeType === 3)!);
          const lines = new Set([...text.getClientRects()].map(({ top }) => top)).size;
          const label = text.getBoundingClientRect();
          return {
            top: box.top,
            lines,
            fits: label.left >= box.left && label.right <= box.right,
            clear:
              !badge ||
              (badge.left >= box.left && badge.right <= box.right && badge.bottom <= label.top + 1),
          };
        }),
      );
    expect(tabs).toHaveLength(5);
    expect(new Set(tabs.map(({ top }) => top)).size).toBe(1);
    expect(tabs.map(({ lines, fits, clear }) => ({ lines, fits, clear }))).toEqual(
      tabs.map(() => ({ lines: 1, fits: true, clear: true })),
    );
    await expectNoHorizontalScroll(page);
  }
});
