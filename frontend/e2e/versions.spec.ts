import { readFile } from "node:fs/promises";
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
 * 이슈 #27: 버전별 변경 이력과 이전 파일 보관. 화면과 실제 서버를 이어서 본다.
 * 실패와 재시도, 올리기와 겹치는 경우, 24시간 뒤의 디스크는 backend/tests/test_versions.py가 본다.
 */

const headers = { Origin: process.env.E2E_ORIGIN! };
const control = `http://127.0.0.1:${process.env.E2E_GITHUB_PORT}`;
const HOSTILE = [
  "# 큰 제목",
  "<script>window.hacked = 1</script>",
  '<img src="x" onerror="window.hacked = 1">',
  "[눌러](javascript:window.hacked=1) [안전](https://example.com/a)",
  "![그림](https://example.com/x.png)",
  "**굵게**",
].join("\n\n");

interface Member {
  id: string;
  name: string;
  context: BrowserContext;
  request: APIRequestContext;
}
interface FileItem {
  id: string;
  original_name: string;
  size: number;
}
interface Program {
  id: string;
  version: string | null;
  updated_at: string;
  installers: FileItem[];
  version_count: number;
  previous_installer_count: number;
  next_removed_version: { version: string; file_count: number; size: number } | null;
}
interface Version {
  id: string;
  version: string | null;
  notes: string;
  is_current: boolean;
  released_at: string | null;
  files: FileItem[];
  files_removed: boolean;
}

let contexts: BrowserContext[] = [];
let problems: string[] = [];
let serial = 0;
const unique = (kind: string) => `ver-${kind}-${Date.now().toString(36)}${++serial}`;

test.beforeEach(() => {
  problems = [];
});
test.afterEach(async () => {
  await Promise.all(contexts.map((context) => context.close()));
  contexts = [];
  expect(problems).toEqual([]);
});

const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });
const status = (page: Page, text: string) =>
  page.getByRole("status").filter({ hasText: text });
const button = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });
const link = (scope: Page | Locator, name: string) =>
  scope.getByRole("link", { name, exact: true });
/** 상세의 변경 이력 */
const history = (page: Page) => page.getByRole("region", { name: "변경 이력", exact: true });
const entries = (page: Page) => history(page).locator("ol > li:has(h3)");
/** 접힌 버전을 여는 버튼 */
const toggle = (page: Page, version: string) =>
  history(page).getByRole("button", { name: new RegExp(`^${version.replaceAll(".", "\\.")} `) }).and(
    page.locator("[aria-expanded]"),
  );

/** 내용이 이름마다 다른 ZIP. 다른 버전의 파일이 오면 알 수 있다. */
const archive = (name: string, size = 100) =>
  Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), Buffer.from(name)], size);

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
  const response = await fetch(`${control}/__members`, {
    method: "POST",
    body: JSON.stringify(people),
  });
  expect(response.ok).toBe(true);
  const created = (await response.json()) as { id: string; token: string }[];
  return Promise.all(
    created.map(async ({ id, token }, index) => {
      const context = await openContext(browser, token);
      return { id, name: people[index]!.name, context, request: context.request };
    }),
  );
}

async function openAdmin(browser: Browser) {
  const context = await openContext(browser);
  const response = await context.request.post("/api/auth/login", {
    data: { email: process.env.E2E_ADMIN_EMAIL!, password: process.env.E2E_PASSWORD! },
  });
  expect(response.ok()).toBe(true);
  return { context, request: context.request };
}

async function openPage(context: BrowserContext, path: string): Promise<Page> {
  const page = await context.newPage();
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) problems.push(message.text());
  });
  page.on("dialog", (dialog) => {
    problems.push(`${dialog.type()}: ${dialog.message()}`);
    void dialog.dismiss();
  });
  await page.goto(path);
  return page;
}

async function register(request: APIRequestContext, name: string, data: object = {}) {
  const response = await request.post("/api/programs", {
    data: {
      name,
      type: "local",
      summary: "버전 시험",
      status: "operating",
      visibility: "members",
      ...data,
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as Program).id;
}

const postFile = (request: APIRequestContext, id: string, name: string, size?: number) =>
  request.post(`/api/programs/${id}/files?kind=installer&filename=${encodeURIComponent(name)}`, {
    data: archive(name, size),
  });
async function upload(request: APIRequestContext, id: string, name: string, size?: number) {
  const response = await postFile(request, id, name, size);
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as FileItem;
}

async function read(request: APIRequestContext, id: string) {
  const response = await request.get(`/api/programs/${id}`);
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()) as Program;
}
async function versions(request: APIRequestContext, id: string) {
  const response = await request.get(`/api/programs/${id}/versions?size=50`);
  expect(response.status(), await response.text()).toBe(200);
  return ((await response.json()) as { items: Version[] }).items;
}
const postVersion = async (request: APIRequestContext, id: string, version: string, notes = "") =>
  request.post(`/api/programs/${id}/versions`, {
    data: { version, notes, expected_updated_at: (await read(request, id)).updated_at },
  });
async function release(request: APIRequestContext, id: string, version: string, notes?: string) {
  const response = await postVersion(request, id, version, notes);
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as Program;
}
async function patchProgram(request: APIRequestContext, id: string, data: object) {
  const { updated_at } = await read(request, id);
  const response = await request.patch(`/api/programs/${id}`, {
    data: { ...data, expected_updated_at: updated_at },
  });
  expect(response.ok(), await response.text()).toBe(true);
}
const fileStatus = async (request: APIRequestContext, file: FileItem) =>
  (await request.get(`/api/files/${file.id}`)).status();
async function usedBytes(request: APIRequestContext) {
  const me = (await (await request.get("/api/me")).json()) as { storage: { used_bytes: number } };
  return me.storage.used_bytes;
}
const readRows = async () =>
  (await (await fetch(`${control}/__rows`)).json()) as Record<string, Record<string, string>[]>;

/** 버전마다 파일이 하나씩 있는 프로그램. 첫 이름은 등록할 때의 버전이고 그 파일만 2KB다. */
async function withVersions(request: APIRequestContext, names: string[], data: object = {}) {
  const id = await register(request, unique("프로그램"), { version: names[0], ...data });
  const files: FileItem[] = [];
  for (const [index, name] of names.entries()) {
    if (index > 0) await release(request, id, name, `${name}의 변경 내용`);
    files.push(await upload(request, id, `${name}.zip`, index === 0 ? 2048 : undefined));
  }
  return { id, files };
}

async function tabTo(page: Page, target: Locator) {
  for (let count = 0; count < 120; count++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab으로 닿지 않습니다.");
}
/** Tab으로 가서 Enter를 누른다. */
async function press(page: Page, target: Locator) {
  await tabTo(page, target);
  expect(await target.evaluate((element) => getComputedStyle(element).outlineStyle)).not.toBe(
    "none",
  );
  await page.keyboard.press("Enter");
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/** 누르면 받아지는 파일의 내용 */
async function downloaded(page: Page, act: () => Promise<void>) {
  const started = page.waitForEvent("download");
  await act();
  const download = await started;
  return { name: download.suggestedFilename(), content: await readFile(await download.path()) };
}

test("키보드만으로 새 버전을 내고, 이전 파일을 받고, 고치고, 지운다", async ({ browser }) => {
  test.slow();
  const [owner] = await addMembers(browser, "owner");
  const { request } = owner!;
  const name = unique("키보드");
  const id = await register(request, name, { version: "1.0" });
  const old = await upload(request, id, "old.zip");
  const page = await openPage(owner!.context, `/programs/${id}`);

  await test.step("기록이 없는 프로그램에서 새 버전 화면으로 간다", async () => {
    await expect(history(page)).toContainText(
      "아직 기록한 버전이 없습니다. 새 버전을 만들면 지금 설치 파일은 이전 버전으로 보관됩니다.",
    );
    await expectNoHorizontalScroll(page);
    await press(page, link(history(page), "새 버전"));
    await expect(heading(page, "새 버전")).toBeFocused();
    await expect(
      page.getByText("지금 버전 1.0의 설치 파일 1개는 이전 버전으로 보관됩니다."),
    ).toBeVisible();
    await expect(page.getByText(/지워집니다/)).toHaveCount(0);
    await expectNoHorizontalScroll(page);
  });

  await test.step("빈 이름은 보내지 않고, 이름과 내용과 파일을 넣어 만든다", async () => {
    const version = page.getByRole("textbox", { name: "버전" });
    await press(page, button(page, "새 버전 만들기"));
    await expect(version).toBeFocused();
    await expect(page.getByText("버전을 입력해 주세요.")).toBeVisible();
    await page.keyboard.type("1.1");
    await tabTo(page, page.getByRole("textbox", { name: "변경 내용" }));
    await page.keyboard.type("- 폴더 이름을 고릅니다.");
    const chooser = page.waitForEvent("filechooser");
    await press(page, button(page, "설치 파일 추가"));
    await (await chooser).setFiles([
      { name: "new.zip", mimeType: "application/zip", buffer: archive("new.zip") },
    ]);
    await expect(page.getByText("new.zip", { exact: true })).toBeVisible();
    await expectNoHorizontalScroll(page);
    await press(page, button(page, "새 버전 만들기"));
    await expect(heading(page, name)).toBeFocused();
    await expect(status(page, "1.1 버전을 만들고 파일 1개를 올렸습니다.")).toBeVisible();
  });

  await test.step("새 파일은 새 버전에, 있던 파일은 이전 버전에 있다", async () => {
    const program = await read(request, id);
    expect(program).toMatchObject({ version: "1.1", version_count: 2, previous_installer_count: 1 });
    expect(program.installers.map((file) => file.original_name)).toEqual(["new.zip"]);
    expect(await versions(request, id)).toMatchObject([
      { version: "1.1", is_current: true, notes: "- 폴더 이름을 고릅니다.", files_removed: false },
      { version: "1.0", is_current: false, notes: "", released_at: null, files: [{ id: old.id }] },
    ]);
    await expect(entries(page).first()).toContainText("지금 버전");
    await expect(entries(page).first()).toContainText("설치 파일 1개는 위의 '받기'에 있습니다.");
    await expect(toggle(page, "1.0")).toHaveAttribute("aria-expanded", "false");
    await expect(toggle(page, "1.0")).toContainText("날짜 기록 없음 · 설치 파일 1개");
    expect((await toggle(page, "1.0").boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expect(history(page).getByText("old.zip")).toHaveCount(0);
  });

  await test.step("이전 파일을 받는다", async () => {
    await press(page, toggle(page, "1.0"));
    await expect(toggle(page, "1.0")).toHaveAttribute("aria-expanded", "true");
    await expect(history(page)).toContainText("악성 코드 검사를 하지 않습니다.");
    await expectNoHorizontalScroll(page);
    const file = await downloaded(page, () =>
      press(page, link(history(page), "1.0 old.zip 다운로드")),
    );
    expect(file.name).toBe("old.zip");
    expect(file.content.equals(archive("old.zip"))).toBe(true);
  });

  await test.step("이전 버전을 고친다. 바꾼 항목만 보낸다", async () => {
    await press(page, button(history(page), "1.0 고치기"));
    const form = page.getByRole("form", { name: "1.0 고치기" });
    await expect(form.getByRole("textbox", { name: "버전" })).toBeFocused();
    await expectNoHorizontalScroll(page);
    await tabTo(page, form.getByRole("textbox", { name: "변경 내용" }));
    await page.keyboard.type("처음 낸 버전");
    const sent = page.waitForRequest((item) => item.method() === "PATCH");
    await press(page, button(form, "저장"));
    expect((await sent).postDataJSON()).toEqual({ notes: "처음 낸 버전" });
    await expect(status(page, "저장했습니다.")).toBeVisible();
    await expect(button(history(page), "1.0 고치기")).toBeFocused();
    await expect(history(page).getByText("처음 낸 버전")).toBeVisible();
    expect(await versions(request, id)).toHaveLength(2);
  });

  await test.step("이전 파일을 지우면 용량이 바로 준다", async () => {
    const before = await usedBytes(request);
    const remove = button(history(page), "1.0 old.zip 삭제");
    const dialog = page.getByRole("dialog", { name: "1.0의 old.zip 파일을 삭제할까요?" });
    await press(page, remove);
    await expect(button(dialog, "취소")).toBeFocused();
    await expect(dialog).toContainText("바로 지워지며 되돌릴 수 없습니다. 변경 내용은 남습니다.");
    await expectNoHorizontalScroll(page);
    await page.keyboard.press("Escape");
    await expect(remove).toBeFocused();
    await press(page, remove);
    await press(page, button(dialog, "파일 삭제"));
    await expect(status(page, "파일을 삭제했습니다.")).toBeVisible();
    await expect(toggle(page, "1.0")).toBeFocused();
    await expect(history(page).getByText("설치 파일이 없습니다.")).toBeVisible();
    await expect(history(page).getByText("처음 낸 버전")).toBeVisible();
    expect(await usedBytes(request)).toBe(before - old.size);
    expect(await fileStatus(request, old)).toBe(404);
    expect((await versions(request, id))[1]).toMatchObject({ files: [], files_removed: false });
  });
});

test("버전 칸만 고치거나 파일만 올리면 새 버전이 생기지 않는다", async ({ browser }) => {
  const [owner] = await addMembers(browser, "owner");
  const { request } = owner!;
  const { id, files } = await withVersions(request, ["1.0", "1.1"]);
  // 상세에서 받아 둔 이력도 고친 뒤에 바뀌는지 본다.
  const page = await openPage(owner!.context, `/programs/${id}`);
  await expect(entries(page).first()).toContainText("1.1");
  await link(page, "수정").click();
  const field = page.getByRole("textbox", { name: "버전" });
  await expect(field).toHaveValue("1.1");
  await expect(
    page.getByText("지금 버전의 이름만 고칩니다. 새로 낼 때는 새 버전을 만들어 주세요."),
  ).toBeVisible();
  await expect(page.getByText("지금 버전(1.1)의 파일입니다.")).toBeVisible();

  await test.step("기록이 있으면 비울 수 없고, 이미 있는 이름은 서버가 거절한다", async () => {
    await field.fill("");
    await button(page, "저장").click();
    await expect(page.getByText("버전을 입력해 주세요.")).toBeVisible();
    await field.fill("1.0");
    await button(page, "저장").click();
    await expect(page.getByText("이미 있는 버전입니다.")).toBeVisible();
    await expect(field).toBeFocused();
    expect((await read(request, id)).version).toBe("1.1");
  });

  await field.fill("1.1.1");
  await button(page, "저장").click();
  await expect(status(page, "저장했습니다.")).toBeVisible();
  await upload(request, id, "more.zip");
  expect(await versions(request, id)).toMatchObject([
    { version: "1.1.1", files: [{ id: files[1]!.id }, { original_name: "more.zip" }] },
    { version: "1.0", files: [{ id: files[0]!.id }] },
  ]);
  await expect(entries(page).first()).toContainText("1.1.1");
  await expect(entries(page)).toHaveCount(2);
});

test("지금 이름 그대로면 첫 기록이고, 겹치는 이름과 그사이의 변경은 거절한다", async ({ browser }) => {
  const [owner] = await addMembers(browser, "owner");
  const { request } = owner!;
  const id = await register(request, unique("충돌"), { version: "V1.0" });
  const file = await upload(request, id, "first.zip");
  const page = await openPage(owner!.context, `/programs/${id}/versions/new`);
  const field = page.getByRole("textbox", { name: "버전" });

  await test.step("첫 기록", async () => {
    await field.fill("v1.0");
    await expect(
      status(page, "지금 버전 V1.0의 변경 내용으로 기록합니다. 설치 파일은 지금 버전에 그대로 남습니다."),
    ).toBeVisible();
    await button(page, "변경 내용 기록").click();
    await expect(status(page, "변경 내용을 기록했습니다.")).toBeVisible();
    expect(await versions(request, id)).toMatchObject([
      { version: "v1.0", is_current: true, released_at: null, files: [{ id: file.id }] },
    ]);
  });

  await test.step("이미 있는 이름", async () => {
    await page.goto(`/programs/${id}/versions/new`);
    await field.fill(" V1.0 ");
    await button(page, "새 버전 만들기").click();
    await expect(page.getByText("이미 있는 버전입니다.")).toBeVisible();
    await expect(field).toBeFocused();
    const again = await postVersion(request, id, "V1.0");
    expect(again.status()).toBe(422);
    expect(await versions(request, id)).toHaveLength(1);
  });

  await test.step("그사이 다른 곳에서 만들면 입력을 남기고 알린다", async () => {
    await release(request, id, "2.0");
    await field.fill("2.1");
    await page.getByRole("textbox", { name: "변경 내용" }).fill("늦은 버전");
    await button(page, "새 버전 만들기").click();
    await expect(page.getByRole("alert")).toContainText(
      "그사이 프로그램이 바뀌었습니다. 아래 안내를 확인한 뒤 다시 눌러 주세요.",
    );
    await expect(field).toHaveValue("2.1");
    expect(await versions(request, id)).toHaveLength(2);
    await button(page, "새 버전 만들기").click();
    await expect(status(page, "2.1 버전을 만들었습니다.")).toBeVisible();
  });

  await test.step("동시에 두 번 만들면 하나만 성공한다", async () => {
    const { updated_at } = await read(request, id);
    const answers = await Promise.all(
      ["3.0", "3.0"].map((version) =>
        request.post(`/api/programs/${id}/versions`, {
          data: { version, notes: "", expected_updated_at: updated_at },
        }),
      ),
    );
    expect(answers.map((answer) => answer.status()).sort()).toEqual([201, 409]);
    expect((await versions(request, id)).map(({ version }) => version)).toEqual([
      "3.0",
      "2.1",
      "2.0",
      "v1.0",
    ]);
  });
});

test("여섯 번째 버전은 지워질 파일을 알리고 묻고, 만든 뒤 글만 남긴다", async ({ browser }) => {
  test.slow();
  const [owner, viewer] = await addMembers(browser, "owner", "viewer");
  const { request } = owner!;
  const { id, files } = await withVersions(request, ["1.0", "2.0", "3.0", "4.0", "5.0"]);
  const versionId = (await versions(request, id)).at(-1)!.id;
  const noted = await request.patch(`/api/programs/${id}/versions/${versionId}`, {
    data: { notes: "처음 버전의 글" },
  });
  expect(noted.status()).toBe(200);
  expect((await read(request, id)).next_removed_version).toMatchObject({
    version: "1.0",
    file_count: 1,
    size: files[0]!.size,
  });
  const before = await usedBytes(request);
  const page = await openPage(owner!.context, `/programs/${id}/versions/new`);
  const warning = page.getByText(
    "만들면 1.0의 설치 파일 1개(2KB)가 지워집니다. 최근 5개 버전의 파일만 보관합니다. 변경 내용은 남습니다.",
  );

  await test.step("만들기 전에 버전과 크기를 보이고, 누르면 다시 묻는다", async () => {
    await expect(warning).toBeVisible();
    await expect(page.getByText("만들면 2KB가 비워집니다.")).toBeVisible();
    await expectNoHorizontalScroll(page);
    await page.getByRole("textbox", { name: "버전" }).fill("6.0");
    await button(page, "새 버전 만들기").click();
    const dialog = page.getByRole("dialog", { name: "이전 파일을 지우고 새 버전을 만들까요?" });
    await expect(dialog).toContainText(
      "1.0의 설치 파일 1개(2KB)가 지워지며 되돌릴 수 없습니다.",
    );
    await expect(button(dialog, "취소")).toBeFocused();
    await expectNoHorizontalScroll(page);
    await page.keyboard.press("Enter");
    await expect(button(page, "새 버전 만들기")).toBeFocused();
    expect(await fileStatus(request, files[0]!)).toBe(200);
    expect(await versions(request, id)).toHaveLength(5);

    await page.keyboard.press("Enter");
    await press(page, button(dialog, "지우고 만들기"));
    await expect(status(page, "6.0 버전을 만들었습니다.")).toBeVisible();
  });

  await test.step("가장 오래된 버전의 파일만 404다", async () => {
    const statuses = await Promise.all(files.map((file) => fileStatus(request, file)));
    expect(statuses).toEqual([404, 200, 200, 200, 200]);
    expect(await usedBytes(request)).toBe(before - files[0]!.size);
    const oldest = (await versions(request, id)).at(-1);
    expect(oldest).toMatchObject({
      version: "1.0",
      notes: "처음 버전의 글",
      files: [],
      files_removed: true,
    });
  });

  await test.step("볼 수만 있는 회원도 이력을 더 보고, 지운 까닭을 안다", async () => {
    const other = await openPage(viewer!.context, `/programs/${id}`);
    await expect(
      other.getByText("지금 버전에는 올린 설치 파일이 없습니다. 이전 버전의 설치 파일이 4개 있습니다."),
    ).toBeVisible();
    await press(other, link(other, "변경 이력에서 보기"));
    await expect(history(other).getByRole("heading", { level: 2 })).toBeFocused();
    await expect(other).toHaveURL(new RegExp(`/programs/${id}$`));
    await expect(entries(other)).toHaveCount(5);
    await press(other, button(history(other), "이전 버전 더 보기"));
    await expect(toggle(other, "1.0")).toBeFocused();
    await expect(entries(other)).toHaveCount(6);
    await other.keyboard.press("Enter");
    await expect(history(other)).toContainText("처음 버전의 글");
    await expect(history(other)).toContainText("오래된 버전이라 설치 파일을 지웠습니다.");
    await expect(button(history(other), "이전 버전 더 보기")).toHaveCount(0);
    await expectNoHorizontalScroll(other);
  });
});

test("이력과 이전 파일은 프로그램과 똑같이 보이거나 404다", async ({ browser }) => {
  test.slow();
  const [owner, member, suspended] = await addMembers(browser, "owner", "member", "suspended");
  const admin = await openAdmin(browser);
  const visitor = await openContext(browser);
  const mine = await withVersions(owner!.request, ["1.0", "1.1"]);
  const theirs = await withVersions(suspended!.request, ["1.0", "1.1"]);

  const suspend = await admin.request.patch(`/api/admin/users/${suspended!.id}`, {
    data: { status: "suspended" },
  });
  expect(suspend.ok(), await suspend.text()).toBe(true);

  const see = async (request: APIRequestContext, { id, files }: typeof mine) => {
    const answers = [
      await request.get(`/api/programs/${id}`),
      await request.get(`/api/programs/${id}/versions`),
      ...(await Promise.all(files.map((file) => request.get(`/api/files/${file.id}`)))),
    ];
    const statuses = new Set(answers.map((answer) => answer.status()));
    expect([...statuses]).toHaveLength(1);
    return [...statuses][0];
  };

  const expected = {
    private: { visitor: 404, member: 404, owner: 200, admin: 200, ofSuspended: 404 },
    members: { visitor: 404, member: 200, owner: 200, admin: 200, ofSuspended: 404 },
    public: { visitor: 200, member: 200, owner: 200, admin: 200, ofSuspended: 404 },
  };
  for (const visibility of ["public", "members", "private"] as const) {
    await test.step(visibility, async () => {
      await patchProgram(owner!.request, mine.id, { visibility });
      await patchProgram(admin.request, theirs.id, { visibility });
      expect({
        visitor: await see(visitor.request, mine),
        member: await see(member!.request, mine),
        owner: await see(owner!.request, mine),
        admin: await see(admin.request, mine),
        ofSuspended: await see(member!.request, theirs),
      }).toEqual(expected[visibility]);
      expect(await see(admin.request, theirs)).toBe(200);
    });
  }

  await test.step("공개일 때 알던 주소도 비공개로 바꾸면 404다", async () => {
    await patchProgram(owner!.request, mine.id, { visibility: "public" });
    const page = await openPage(visitor, `/programs/${mine.id}`);
    await toggle(page, "1.0").click();
    const address = await link(history(page), "1.0 1.0.zip 다운로드").getAttribute("href");
    expect((await visitor.request.get(address!)).status()).toBe(200);
    await expect(link(history(page), "새 버전")).toHaveCount(0);
    await expect(history(page).getByRole("button", { name: /고치기|삭제/ })).toHaveCount(0);
    await patchProgram(owner!.request, mine.id, { visibility: "private" });
    for (const { request } of [visitor, member!]) {
      expect((await request.get(address!)).status()).toBe(404);
      expect((await request.get(`/api/programs/${mine.id}/versions`)).status()).toBe(404);
    }
    await page.reload();
    await expect(history(page)).toHaveCount(0);
  });

  await test.step("볼 수만 있는 회원은 만들거나 고칠 수 없다", async () => {
    await patchProgram(owner!.request, mine.id, { visibility: "members" });
    const [, oldest] = await versions(member!.request, mine.id);
    expect((await postVersion(member!.request, mine.id, "9.0")).status()).toBe(403);
    const change = { data: { notes: "바꿈" } };
    const path = `/api/programs/${mine.id}/versions/${oldest!.id}`;
    expect((await member!.request.patch(path, change)).status()).toBe(403);
    expect((await member!.request.delete(`/api/files/${mine.files[0]!.id}`)).status()).toBe(403);
    const page = await openPage(member!.context, `/programs/${mine.id}`);
    await expect(entries(page)).toHaveCount(2);
    await expect(link(history(page), "새 버전")).toHaveCount(0);
    await toggle(page, "1.0").click();
    await expect(link(history(page), "1.0 1.0.zip 다운로드")).toBeVisible();
    await expect(history(page).getByRole("button", { name: /고치기|삭제/ })).toHaveCount(0);
    await page.goto(`/programs/${mine.id}/versions/new`);
    await expect(heading(page, "이 페이지를 볼 권한이 없습니다")).toBeVisible();
    // 관리자는 만들 수 있다.
    expect((await postVersion(admin.request, mine.id, "1.2")).status()).toBe(201);
    expect((await versions(owner!.request, mine.id))[0]).toMatchObject({ version: "1.2" });
  });
});

test("이전 파일이 용량에 들어가고, 10개 한도는 버전마다 센다", async ({ browser }) => {
  test.slow();
  const [owner] = await addMembers(browser, "owner");
  const { request } = owner!;
  const id = await register(request, unique("한도"), { version: "1.0" });
  for (let count = 1; count <= 10; count++) await upload(request, id, `a${count}.zip`);
  const tooMany = await postFile(request, id, "a11.zip");
  expect(tooMany.status()).toBe(409);
  await release(request, id, "1.1");
  for (let count = 1; count <= 10; count++) await upload(request, id, `b${count}.zip`);
  expect((await postFile(request, id, "b11.zip")).status()).toBe(409);
  expect(await usedBytes(request)).toBe(20 * 100);
  expect(await read(request, id)).toMatchObject({ previous_installer_count: 10 });

  const page = await openPage(owner!.context, `/programs/${id}/edit`);
  await expect(page.getByText(/ \/ 2GB 사용$/)).toHaveText(/^2KB/);

  await test.step("이전 파일이 있으면 웹사이트로 바꾸지 못하고 이력으로 간다", async () => {
    await page.getByRole("radio", { name: "웹사이트" }).check();
    await expect(
      page.getByText("이전 버전을 포함해 설치 파일을 먼저 삭제해 주세요."),
    ).toBeVisible();
    await expectNoHorizontalScroll(page);
    await page.getByRole("radio", { name: "로컬 프로그램" }).check();
  });

  await test.step("공개 범위를 넓히면 이전 버전도 보이게 됨을 알린다", async () => {
    await page.getByRole("radio", { name: "전체 공개" }).check();
    await expect(
      status(page, "이전 버전의 변경 내용과 설치 파일 10개도 함께 보이게 됩니다."),
    ).toBeVisible();
    await page.getByRole("radio", { name: "회원 공개" }).check();
    await expect(page.getByText(/함께 보이게 됩니다/)).toHaveCount(0);
  });

  await test.step("링크를 누르면 변경 이력으로 간다", async () => {
    await page.getByRole("radio", { name: "웹사이트" }).check();
    await link(page, "변경 이력에서 10개 지우기").click();
    await button(page.getByRole("dialog"), "나가기").click();
    await expect(history(page).getByRole("heading", { level: 2 })).toBeFocused();
  });
});

test("프로그램을 지우면 모든 버전의 파일이 지울 목록에 오른다", async ({ browser }) => {
  const [owner] = await addMembers(browser, "owner");
  const { request } = owner!;
  const { id, files } = await withVersions(request, ["1.0", "1.1", "1.2"]);
  const stored = (await readRows())
    .program_files!.filter((row) => row.program_id === id)
    .map((row) => row.stored_name);
  expect(stored).toHaveLength(3);

  const page = await openPage(owner!.context, `/programs/${id}`);
  await expect(entries(page)).toHaveCount(3);
  await button(page, "삭제").click();
  const dialog = page.getByRole("dialog", { name: /프로그램을 삭제할까요\?$/ });
  await expect(dialog).toContainText("설치 파일 3개(이전 버전 2개 포함)도 함께 지워집니다.");
  await expect(dialog).toContainText("변경 이력도 모두 지워집니다.");
  await expectNoHorizontalScroll(page);
  await button(dialog, "프로그램 삭제").click();
  await expect(status(page, "프로그램을 삭제했습니다.")).toBeVisible();

  for (const file of files) expect(await fileStatus(request, file)).toBe(404);
  const rows = await readRows();
  expect(rows.program_versions!.filter((row) => row.program_id === id)).toEqual([]);
  expect(rows.program_files!.filter((row) => row.program_id === id)).toEqual([]);
  const waiting = rows.deleted_files!.map((row) => row.stored_name);
  expect(waiting).toEqual(expect.arrayContaining(stored));
  expect(await usedBytes(request)).toBe(0);
});

test("변경 내용의 HTML과 스크립트를 실행하지 않고, 긴 글도 넘치지 않는다", async ({ browser }) => {
  const [owner, viewer] = await addMembers(browser, "owner", "viewer");
  const { request } = owner!;
  const id = await register(request, unique("글자"));
  const page = await openPage(owner!.context, `/programs/${id}/versions/new`);
  const longName = "W".repeat(50);
  await page.getByRole("textbox", { name: "버전" }).fill(longName);
  await page.getByRole("textbox", { name: "변경 내용" }).fill(`${HOSTILE}\n\n${"가".repeat(300)}`);
  await button(page, "변경 내용 미리보기").click();
  const preview = page.getByRole("region", { name: "변경 내용 미리보기 결과" });

  const expectSafe = async (scope: Locator) => {
    await expect(scope.getByText("굵게", { exact: true })).toBeVisible();
    await expect(scope.locator("script, img, [onerror], a[href^='javascript']")).toHaveCount(0);
    await expect(scope.getByRole("link", { name: "안전 (새 탭)" })).toHaveAttribute(
      "href",
      "https://example.com/a",
    );
    expect(await scope.page().evaluate(() => "hacked" in window)).toBe(false);
    await expectNoHorizontalScroll(scope.page());
  };
  await expectSafe(preview);
  await button(page, "새 버전 만들기").click();
  await expect(status(page, `${longName} 버전을 만들었습니다.`)).toBeVisible();
  const other = await openPage(viewer!.context, `/programs/${id}`);
  for (const target of [page, other]) {
    await expectSafe(entries(target).first());
    // 버전 이름이 h3이므로 글의 제목은 h4부터다.
    await expect(
      entries(target).first().getByRole("heading", { level: 4, name: "큰 제목" }),
    ).toBeVisible();
  }

  await test.step("길이를 넘으면 보내지 않고 서버도 거절한다", async () => {
    await page.goto(`/programs/${id}/versions/new`);
    await page.getByRole("textbox", { name: "버전" }).fill("W".repeat(51));
    await page.getByRole("textbox", { name: "변경 내용" }).fill("가".repeat(10_001));
    await button(page, "새 버전 만들기").click();
    await expect(page.getByText("50자까지 입력할 수 있습니다.")).toBeVisible();
    await expect(page.getByText("10,000자까지 입력할 수 있습니다.")).toBeVisible();
    expect((await postVersion(request, id, "W".repeat(51))).status()).toBe(422);
    expect((await postVersion(request, id, "2.0", "가".repeat(10_001))).status()).toBe(422);
    expect(await versions(request, id)).toHaveLength(1);
  });
});

test("답을 잃어도 두 번 만들지 않고, 저장하지 않고 떠나면 묻는다", async ({ browser }) => {
  const [owner] = await addMembers(browser, "owner");
  const { request } = owner!;
  const { id } = await withVersions(request, ["1.0", "1.1"]);
  const page = await openPage(owner!.context, `/programs/${id}`);
  const dialog = page.getByRole("dialog", { name: "저장하지 않고 나갈까요?" });

  await test.step("고치던 중에 떠나기", async () => {
    await button(history(page), "1.1 고치기").click();
    const form = page.getByRole("form", { name: "1.1 고치기" });
    await form.getByRole("textbox", { name: "변경 내용" }).fill("쓰던 글");
    await link(history(page), "새 버전").click();
    await expect(button(dialog, "계속 작성")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(form.getByRole("textbox", { name: "변경 내용" })).toHaveValue("쓰던 글");
    await link(history(page), "새 버전").click();
    await button(dialog, "나가기").click();
    await expect(heading(page, "새 버전")).toBeVisible();
    expect((await versions(request, id))[0]!.notes).toBe("1.1의 변경 내용");
  });

  await page.getByRole("textbox", { name: "버전" }).fill("1.2");
  await page.getByRole("textbox", { name: "변경 내용" }).fill("한 번만");
  await link(page, "취소").click();
  await button(dialog, "계속 작성").click();

  // 서버는 만들었지만 답이 오지 않는다.
  await page.route("**/api/programs/*/versions", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch();
    await route.abort();
  });
  await button(page, "새 버전 만들기").click();
  await expect(status(page, "1.2 버전을 만들었습니다.")).toBeVisible();
  expect((await versions(request, id)).map(({ version }) => version)).toEqual(["1.2", "1.1", "1.0"]);
});

test.describe("다시 정리", () => {
  let modelDock: Server;
  let configure: (enabled: boolean) => Promise<void>;

  test.beforeEach(async ({ browser }) => {
    modelDock = createServer((request, response) => {
      request.resume();
      request.on("end", () => {
        const content = JSON.stringify({
          summary: "새 소개",
          description: "",
          features: [],
          tech_stack: [],
          install_guide: null,
          tags: [],
          program_type: "local",
        });
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(
          JSON.stringify({
            choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }],
          }),
        );
      });
    });
    await new Promise<void>((resolve) => modelDock.listen(0, "127.0.0.1", resolve));
    const { port } = modelDock.address() as AddressInfo;
    const admin = await openAdmin(browser);
    configure = async (enabled) => {
      const response = await admin.request.put("/api/admin/integrations", {
        data: {
          modeldock: {
            base_url: enabled ? `http://127.0.0.1:${port}` : null,
            model: enabled ? "e2e-model" : null,
            timeout_seconds: 120,
            max_input_chars: 24_000,
          },
          limits: { import_daily_limit: 1000, storage_user_quota_bytes: 2 * 1024 ** 3 },
        },
      });
      expect(response.ok(), await response.text()).toBe(true);
    };
    await configure(true);
  });
  // 바깥의 afterEach보다 먼저 돌아 관리자의 컨텍스트가 아직 열려 있다.
  test.afterEach(async () => {
    await configure(false);
    await new Promise((resolve) => modelDock.close(resolve));
  });

  test("새 버전으로 기록하면 버전만 빼고 적용한 뒤 새 버전 화면으로 간다", async ({ browser }) => {
    const [owner] = await addMembers(browser, "owner");
    const { request } = owner!;
    const repo = `public-${unique("repo")}`;
    const id = await register(request, unique("정리"), {
      version: "0.1",
      github_url: `https://github.com/example/${repo}`,
    });
    const file = await upload(request, id, "kept.zip");
    const page = await openPage(owner!.context, `/programs/${id}/reimport`);
    await button(page, "정리 시작").click();
    await page.getByRole("checkbox", { name: "한 줄 소개 바꾸기" }).check();
    await page.getByRole("checkbox", { name: "버전 바꾸기" }).check();
    const group = page.getByRole("radiogroup", { name: /버전을 어떻게 바꿀까요\?/ });
    await expect(group.getByRole("radio", { checked: true })).toHaveCount(0);
    await button(page, "고른 항목 적용").click();
    await expect(page.getByText("버전을 어떻게 바꿀지 골라 주세요.")).toBeVisible();
    await expect(group.getByRole("radio").first()).toBeFocused();
    await group.getByRole("radio", { name: "새 버전으로 기록" }).check();
    await expectNoHorizontalScroll(page);
    const sent = page.waitForRequest((item) => item.method() === "PATCH");
    await button(page, "적용하고 새 버전 만들기").click();
    expect((await sent).postDataJSON()).not.toHaveProperty("version");

    await expect(
      status(page, "고른 항목 1개를 적용했습니다. 이어서 새 버전을 만들어 주세요."),
    ).toBeVisible();
    await expect(page.getByRole("textbox", { name: "버전" })).toHaveValue("1.2.0");
    expect(await read(request, id)).toMatchObject({ version: "0.1", summary: "새 소개" });
    await button(page, "새 버전 만들기").click();
    await expect(status(page, "1.2.0 버전을 만들었습니다.")).toBeVisible();
    expect(await versions(request, id)).toMatchObject([
      { version: "1.2.0", files: [] },
      { version: "0.1", files: [{ id: file.id }] },
    ]);
  });
});
