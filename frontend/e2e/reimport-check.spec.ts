import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import {
  type APIRequestContext,
  type Browser,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";

/*
 * 이슈 #21 검증. 적용하기 전과 뒤에 DB의 프로그램, 태그, 파일, 분류 표를 모든 행과 열까지 비교해
 * 고르지 않은 것이 하나라도 바뀌면 실패한다.
 */

const headers = { Origin: process.env.E2E_ORIGIN! };
const githubServer = `http://127.0.0.1:${process.env.E2E_GITHUB_PORT}`;
/** server.py의 `FakeGithub.OWNER_TOKEN` */
const OWNER_TOKEN = "github_pat_e2e_owner_0123456789";
const ADMIN_TOKEN = "github_pat_e2e_admin_0123456789";
const ZIP = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), Buffer.alloc(100)]);

type Row = Record<string, string | null>;
type Rows = Record<string, Row[]>;
interface Program {
  id: string;
  summary: string;
  updated_at: string;
}

let admin: APIRequestContext;
let modelDock: Server;
/** 가짜 ModelDock의 답. 시험이 바꾼다. */
let answer: Record<string, unknown>;
let modelStatus: number;

let serial = 0;
const repoName = (kind: string) => `${kind}-${Date.now()}-${++serial}`;
const urlOf = (name: string) => `https://github.com/example/${name}`;
const button = (page: Page | Locator, name: string) =>
  page.getByRole("button", { name, exact: true });
const row = (page: Page, name: string) =>
  page.getByRole("checkbox", { name: `${name} 바꾸기`, exact: true });
/** 버전을 고르면 새 버전으로 남길지도 골라야 한다 (6단계 UX 스펙 3.5). */
const renameOnly = (page: Page) => page.getByRole("radio", { name: "이름만 고치기" }).check();
const compared = (page: Page) => page.getByRole("heading", { level: 2, name: /^달라진 항목/ });
const applied = (page: Page, count: number) =>
  expect(page.getByText(`고른 항목 ${count}개를 적용했습니다.`)).toBeVisible();
const addDialog = (page: Page) =>
  page.getByRole("dialog", { name: "비공개 저장소의 내용을 더할까요?" });

const readRows = async () => (await (await fetch(`${githubServer}/__rows`)).json()) as Rows;
const keyOf = (item: Row) => item.id ?? item.stored_name ?? `${item.program_id}/${item.tag_id}`;

/** 두 시점 사이에 달라진 것. `표 행 열` 또는 `표 +행`, `표 -행`이다. */
function diffRows(before: Rows, after: Rows): string[] {
  const changes: string[] = [];
  for (const table of Object.keys(before)) {
    const old = new Map(before[table]!.map((item) => [keyOf(item), item]));
    const now = new Map(after[table]!.map((item) => [keyOf(item), item]));
    for (const key of old.keys()) if (!now.has(key)) changes.push(`${table} -${key}`);
    for (const [key, item] of now) {
      const previous = old.get(key);
      if (!previous) changes.push(`${table} +${key}`);
      else {
        for (const column of Object.keys(item)) {
          if (item[column] !== previous[column]) changes.push(`${table} ${key} ${column}`);
        }
      }
    }
  }
  return changes.sort();
}

/** 이 프로그램에서 `columns`와 수정 시각만 바뀌었다. */
async function expectOnly(before: Rows, id: string, columns: string[]) {
  const wanted = [...columns, "updated_at"].map((column) => `programs ${id} ${column}`).sort();
  expect(diffRows(before, await readRows())).toEqual(wanted);
}
const stored = async (id: string) =>
  (await readRows()).programs!.find((item) => item.id === id)!;

async function configure(enabled: boolean) {
  const { port } = modelDock.address() as AddressInfo;
  const response = await admin.put("/api/admin/integrations", {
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
  expect(response.ok()).toBe(true);
}

/** 고를 수 있는 항목과 고를 수 없는 항목을 모두 채운 프로그램 */
async function register(page: Page, data: Record<string, unknown>): Promise<Program> {
  const categories = (await (await page.request.get("/api/categories")).json()) as {
    items: { id: string }[];
  };
  const response = await page.request.post("/api/programs", {
    headers,
    data: {
      type: "local",
      name: "내 이름",
      summary: "지금 소개",
      status: "stopped",
      description: "지금 상세",
      features: ["지금 기능"],
      usage_guide: "지금 사용법",
      install_guide: "지금 설치",
      tech_stack: ["Rust"],
      tags: ["지금태그"],
      version: "0.1",
      download_url: "https://example.com/down",
      supported_os: ["windows"],
      category_id: categories.items[0]!.id,
      confirm_duplicate: true,
      ...data,
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as Program;
}

async function patchElsewhere(page: Page, program: Program, data: Record<string, unknown>) {
  const now = (await (await page.request.get(`/api/programs/${program.id}`)).json()) as Program;
  const response = await page.request.patch(`/api/programs/${program.id}`, {
    headers,
    data: { ...data, expected_updated_at: now.updated_at },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

/** 다시 정리하고 비교 화면의 주소를 준다. */
async function reimport(page: Page, id: string, consents = false): Promise<string> {
  await page.goto(`/programs/${id}/reimport`);
  await button(page, "정리 시작").click();
  if (consents) await button(page, "동의하고 정리하기").click();
  await expect(compared(page)).toBeFocused();
  expect(await page.locator("input:checked").count()).toBe(0);
  return page.url();
}

function watchPatches(page: Page) {
  const seen: { status: number; body: Record<string, unknown> }[] = [];
  page.on("response", (response) => {
    if (response.request().method() !== "PATCH") return;
    const body = response.request().postDataJSON() as Record<string, unknown>;
    seen.push({ status: response.status(), body });
  });
  return seen;
}

async function signInAsAdmin(browser: Browser, page: Page): Promise<Page> {
  const context = await browser.newContext({
    baseURL: process.env.E2E_ORIGIN!,
    viewport: page.viewportSize(),
    locale: "ko-KR",
    storageState: await admin.storageState(),
  });
  return context.newPage();
}

/** 로그인은 IP마다 횟수 제한이 있어 시험마다 하지 않고 파일마다 한 번만 한다. */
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

test.beforeEach(async () => {
  modelStatus = 200;
  answer = {
    summary: "새 소개",
    description: "새 상세",
    features: ["새 기능 하나", "새 기능 둘"],
    tech_stack: ["Python", "SQL"],
    install_guide: "새 설치",
    tags: ["새태그"],
    program_type: "local",
  };
  modelDock = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      const message = { role: "assistant", content: JSON.stringify(answer) };
      response.writeHead(modelStatus, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ choices: [{ index: 0, finish_reason: "stop", message }] }));
    });
  });
  await new Promise<void>((resolve) => modelDock.listen(0, "127.0.0.1", resolve));
  await configure(true);
});

test.afterEach(async () => {
  await configure(false);
  await new Promise((resolve) => modelDock.close(resolve));
});

test("항목을 하나씩 적용하면 그 열만 바뀌고, 같아진 항목은 비교에서 사라진다", async ({
  page,
}) => {
  test.slow();
  const name = repoName("renamed");
  const program = await register(page, { github_url: urlOf(`${name}-old`) });
  // 다른 프로그램도 그대로인지 함께 본다.
  await register(page, { github_url: urlOf(`${name}-old`), tags: ["지금태그", "다른태그"] });
  const before = await readRows();
  const comparison = await reimport(page, program.id);
  // 정리만으로는 아무것도 바뀌지 않는다.
  expect(diffRows(before, await readRows())).toEqual([]);

  const items: [string, string, string | null][] = [
    ["이름", "name", name],
    ["한 줄 소개", "summary", "새 소개"],
    ["설치와 실행 방법", "install_guide", "새 설치"],
    ["상세 소개", "description", "새 상세"],
    ["주요 기능", "features", null],
    ["태그", "tags", null],
    ["기술 스택", "tech_stack", null],
    ["버전", "version", "1.2.0"],
    ["GitHub 주소", "github_url", urlOf(name)],
  ];
  for (const [index, [label, column, value]] of items.entries()) {
    const left = items.slice(index).map(([item]) => `${item} 바꾸기`);
    await expect(compared(page)).toHaveText(`달라진 항목 ${left.length}개`);
    await expect(page.locator("label:has(input[type=checkbox])")).toHaveText(left);
    await expect(page.locator("input:checked")).toHaveCount(0);

    const rows = await readRows();
    await row(page, label).check();
    if (column === "version") await renameOnly(page);
    await button(page, "고른 항목 적용").click();
    await applied(page, 1);
    if (column === "tags") {
      // 태그는 연결만 바뀐다. 이 프로그램이 아닌 연결과 태그 이름은 그대로다.
      const changes = diffRows(rows, await readRows());
      expect(
        changes
          .filter((item) => !item.startsWith("tags +"))
          .map((item) => item.replace(/\/.*/, "")),
      ).toEqual([
        `program_tags +${program.id}`,
        `program_tags -${program.id}`,
        `programs ${program.id} updated_at`,
      ]);
      const saved = (await (await page.request.get(`/api/programs/${program.id}`)).json()) as {
        tags: string[];
      };
      expect(saved.tags).toEqual(["새태그"]);
    } else {
      await expectOnly(rows, program.id, [column]);
      if (value !== null) expect((await stored(program.id))[column]).toBe(value);
    }
    // 같은 결과를 다시 연다. 새로 정리하지 않는다.
    await page.goto(comparison);
  }
  await expect(compared(page)).toHaveText("달라진 항목이 없습니다.");
  await expect(button(page, "고른 항목 적용")).toHaveCount(0);
  const { features, tech_stack } = await stored(program.id);
  expect([features, tech_stack].map((value) => JSON.parse(value!) as unknown)).toEqual([
    answer.features,
    answer.tech_stack,
  ]);
});

test("종류를 바꾸면 알린 값만 지워지고, 고르지 않은 항목은 그대로다", async ({ page }) => {
  test.slow();
  answer.program_type = "website";
  const name = repoName("public");
  const program = await register(page, { github_url: urlOf(name) });
  const upload = `/api/programs/${program.id}/files?kind=installer&filename=a.zip`;
  const file = await page.request.post(upload, { headers, data: ZIP });
  expect(file.status()).toBe(201);
  const comparison = await reimport(page, program.id);

  // 설치 파일이 있으면 웹사이트로 바꿀 수 없다.
  await expect(row(page, "종류")).toBeDisabled();
  await expect(page.getByText("이전 버전을 포함해 설치 파일을 먼저 삭제해 주세요.")).toBeVisible();
  const { id: fileId } = (await file.json()) as { id: string };
  expect((await page.request.delete(`/api/files/${fileId}`, { headers })).status()).toBe(204);
  await page.goto(comparison);

  const rows = await readRows();
  await expect(row(page, "접속 주소")).toHaveCount(0);
  await row(page, "설치와 실행 방법").check();
  await row(page, "종류").check();
  await expect(row(page, "설치와 실행 방법")).toHaveCount(0);
  await expect(page.getByText("1개를 골랐습니다.")).toBeVisible();
  const erased = "지원 OS, 다운로드 주소, 설치와 실행 방법";
  await expect(
    page.getByText(new RegExp(`^적용하면 ${erased}[이가] 지워집니다\\.$`)),
  ).toBeVisible();
  await button(page, "고른 항목 적용").click();
  await expect(row(page, "접속 주소")).toBeFocused();
  await row(page, "접속 주소").check();
  await button(page, "고른 항목 적용").click();
  const dialog = page.getByRole("dialog", { name: "종류를 바꿔 적용할까요?" });
  await expect(dialog).toContainText(erased);
  await button(dialog, "취소").click();
  expect(diffRows(rows, await readRows())).toEqual([]);

  await button(page, "고른 항목 적용").click();
  await button(dialog, "바꿔서 적용").click();
  await applied(page, 2);
  await expectOnly(rows, program.id, [
    "type",
    "website_url",
    "supported_os",
    "download_url",
    "install_guide",
  ]);
  expect(await stored(program.id)).toMatchObject({
    type: "website",
    website_url: "https://example.com",
    supported_os: "[]",
    download_url: null,
    install_guide: "",
  });
});

test("비공개 저장소: 비교하는 사이 공개되면 충돌, 다시 고르면 공개 확인을 거친다", async ({
  page,
}) => {
  test.slow();
  const name = repoName("private");
  const program = await register(page, { github_url: urlOf(name) });
  const patches = watchPatches(page);
  await reimport(page, program.id, true);
  await row(page, "한 줄 소개").check();
  await row(page, "버전").check();
  await renameOnly(page);

  await patchElsewhere(page, program, { visibility: "members", version: "0.2" });
  const rows = await readRows();
  await button(page, "고른 항목 적용").click();
  await expect(page.getByText(/^그 사이에 다른 곳에서 내용이 바뀌었습니다/)).toBeFocused();
  // 남이 바꾼 항목의 선택만 풀리고, 공개 범위처럼 비교에 없는 항목도 덮어쓰지 않는다.
  await expect(row(page, "한 줄 소개")).toBeChecked();
  await expect(row(page, "버전")).not.toBeChecked();
  await expect(page.getByRole("region", { name: "버전" })).toContainText("0.2");
  expect(diffRows(rows, await readRows())).toEqual([]);

  await button(page, "고른 항목 적용").click();
  await expect(addDialog(page)).toContainText("이 프로그램은 회원 공개입니다.");
  await expect(addDialog(page)).toContainText("로그인한 회원이");
  await button(addDialog(page), "취소").click();
  await expect(row(page, "한 줄 소개")).toBeChecked();
  expect(diffRows(rows, await readRows())).toEqual([]);

  // 묻는 사이에 또 바뀌면 확인했어도 저장하지 않는다.
  await button(page, "고른 항목 적용").click();
  await expect(addDialog(page)).toBeVisible();
  await patchElsewhere(page, program, { visibility: "public" });
  const wider = await readRows();
  await button(addDialog(page), "확인하고 적용").click();
  await expect(addDialog(page)).toHaveCount(0);
  await expect(page.getByText(/^그 사이에 다른 곳에서 내용이 바뀌었습니다/)).toBeFocused();
  expect(diffRows(wider, await readRows())).toEqual([]);

  // 앞의 확인을 이어 쓰지 않고, 넓어진 범위로 다시 묻는다.
  await button(page, "고른 항목 적용").click();
  await expect(addDialog(page)).toContainText("이 프로그램은 전체 공개입니다.");
  await button(addDialog(page), "확인하고 적용").click();
  await applied(page, 1);
  await expectOnly(wider, program.id, ["summary", "source_private"]);
  expect(await stored(program.id)).toMatchObject({ version: "0.2", source_private: "1" });
  expect(patches.map(({ status, body }) => [status, body.confirm_private_source])).toEqual([
    [409, undefined],
    [409, undefined],
    [409, undefined],
    [409, true],
    [409, undefined],
    [200, true],
  ]);
});

test("비공개 프로그램에 더할 때는 묻지 않고, 나중에 넓힐 때마다 묻는다", async ({ page }) => {
  test.slow();
  const name = repoName("private");
  const program = await register(page, { github_url: urlOf(name) });
  const before = await readRows();
  await reimport(page, program.id, true);
  await row(page, "상세 소개").check();
  await button(page, "고른 항목 적용").click();
  await applied(page, 1);
  await expectOnly(before, program.id, ["description", "source_private"]);

  for (const [visibility, who] of [
    ["회원 공개", "로그인한 회원이"],
    ["전체 공개", "로그인하지 않은 사람도"],
  ] as const) {
    const rows = await readRows();
    await page.goto(`/programs/${program.id}/edit`);
    await page.getByRole("radio", { name: visibility }).check();
    await button(page, "저장").click();
    const dialog = page.getByRole("dialog", { name: "비공개 저장소의 내용을 공개할까요?" });
    await expect(dialog).toContainText(who);
    expect(diffRows(rows, await readRows())).toEqual([]);
    await button(dialog, "확인하고 저장").click();
    await expect(page).toHaveURL(new RegExp(`/programs/${program.id}$`));
    await expectOnly(rows, program.id, ["visibility"]);
  }
});

test("겹치는 주소와 비공개 내용을 차례로 확인하고, 동의하지 않으면 바뀌지 않는다", async ({
  page,
}) => {
  test.slow();
  const name = repoName("private");
  await register(page, { github_url: urlOf(name) });
  const program = await register(page, {
    github_url: urlOf(`${name}-old`),
    visibility: "public",
  });
  const rows = await readRows();
  await page.goto(`/programs/${program.id}/reimport`);
  await button(page, "정리 시작").click();
  await button(page, "동의하지 않고 돌아가기").click();
  await expect(page).toHaveURL(new RegExp(`/programs/${program.id}$`));
  const received = async () =>
    (
      (await (await fetch(`${githubServer}/__received/${name}-old`)).json()) as {
        path: string;
      }[]
    ).map(({ path }) => path);
  expect(await received()).toEqual([""]);

  await reimport(page, program.id, true);
  const patches = watchPatches(page);
  await row(page, "GitHub 주소").check();
  await button(page, "고른 항목 적용").click();
  await button(page, "그래도 적용").click();
  await expect(addDialog(page)).toBeVisible();
  expect(diffRows(rows, await readRows())).toEqual([]);
  await button(addDialog(page), "확인하고 적용").click();
  await applied(page, 1);
  await expectOnly(rows, program.id, ["github_url", "source_private"]);
  expect(patches.map(({ status }) => status)).toEqual([409, 409, 200]);
  expect(patches[2]!.body).toEqual({
    ...patches[0]!.body,
    confirm_duplicate: true,
    confirm_private_source: true,
  });
});

test("관리자는 본인의 토큰으로 회원의 프로그램을 다시 정리하고 소유자는 그대로다", async ({
  page,
  browser,
}) => {
  test.slow();
  const putToken = async (client: APIRequestContext, token: string) =>
    expect((await client.put("/api/me/github-token", { headers, data: { token } })).ok()).toBe(
      true,
    );
  const received = async (name: string) =>
    (await (await fetch(`${githubServer}/__received/${name}`)).json()) as {
      authorization: string | null;
    }[];
  await putToken(page.request, OWNER_TOKEN);
  await putToken(admin, ADMIN_TOKEN);
  const adminPage = await signInAsAdmin(browser, page);
  try {
    const name = repoName("public");
    const program = await register(page, { github_url: urlOf(name) });
    const rows = await readRows();
    await adminPage.goto(`/programs/${program.id}`);
    await adminPage.getByRole("link", { name: "다시 정리" }).click();
    await expect(
      adminPage.getByText(
        "관리자 본인의 GitHub 토큰으로 읽습니다. 소유자의 토큰은 쓰지 않습니다.",
      ),
    ).toBeVisible();
    await reimport(adminPage, program.id);
    const tokens = new Set((await received(name)).map(({ authorization }) => authorization));
    expect([...tokens]).toEqual([`Bearer ${ADMIN_TOKEN}`]);

    // 소유자가 관리자의 작업 주소를 열어도 결과를 볼 수 없다.
    await page.goto(adminPage.url());
    await expect(
      page.getByText("자동 정리 결과를 찾을 수 없습니다. 다시 정리해 주세요.").first(),
    ).toBeAttached();
    await expect(compared(page)).toHaveCount(0);

    await row(adminPage, "한 줄 소개").check();
    await button(adminPage, "고른 항목 적용").click();
    await applied(adminPage, 1);
    await expectOnly(rows, program.id, ["summary"]);

    // 비공개 프로그램이어도 관리자의 토큰으로 읽은 비공개 저장소의 내용은 확인해야 소유자에게 보인다.
    const secret = await register(page, { github_url: urlOf(repoName("private")) });
    const secretRows = await readRows();
    await reimport(adminPage, secret.id, true);
    await row(adminPage, "한 줄 소개").check();
    await button(adminPage, "고른 항목 적용").click();
    await expect(addDialog(adminPage)).toContainText("소유자도 볼 수 있습니다.");
    await button(addDialog(adminPage), "취소").click();
    expect(diffRows(secretRows, await readRows())).toEqual([]);
    await button(adminPage, "고른 항목 적용").click();
    await button(addDialog(adminPage), "확인하고 적용").click();
    await applied(adminPage, 1);
    await expectOnly(secretRows, secret.id, ["summary", "source_private"]);

    // 소유자만 볼 수 있는 저장소는 관리자가 정리할 수 없다.
    const restricted = repoName("restricted");
    const hidden = await register(page, { github_url: urlOf(restricted) });
    await adminPage.goto(`/programs/${hidden.id}/reimport`);
    await button(adminPage, "정리 시작").click();
    await expect(
      adminPage.getByText(/저장소가 없거나 볼 권한이 없습니다\./).first(),
    ).toBeAttached();
    expect(await received(restricted)).toMatchObject([
      { authorization: `Bearer ${ADMIN_TOKEN}` },
    ]);

    // 회원은 남의 프로그램을 다시 정리할 수 없다.
    const other = await admin.post("/api/programs", {
      data: {
        type: "local",
        name: "관리자의 것",
        summary: "x",
        status: "operating",
        visibility: "public",
        github_url: urlOf(repoName("public")),
      },
    });
    const { id } = (await other.json()) as Program;
    await page.goto(`/programs/${id}`);
    await expect(page.getByRole("heading", { level: 1, name: "관리자의 것" })).toBeVisible();
    await expect(page.getByRole("link", { name: "다시 정리" })).toHaveCount(0);
    await page.goto(`/programs/${id}/reimport`);
    await expect(
      page.getByRole("heading", { level: 1, name: "이 페이지를 볼 권한이 없습니다" }),
    ).toBeVisible();
  } finally {
    await adminPage.context().close();
    await page.request.delete("/api/me/github-token", { headers });
    await admin.delete("/api/me/github-token");
  }
});

test("ModelDock이 실패하면 GitHub 기본 정보만 비교하고, 없는 항목은 지우지 않는다", async ({
  page,
}) => {
  modelStatus = 500;
  const name = repoName("public");
  const program = await register(page, { github_url: urlOf(name) });
  await reimport(page, program.id);
  await expect(
    page.getByText("한 줄 소개, 기술 스택, 태그는 GitHub의 정보를 그대로 옮긴 것입니다."),
  ).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(5);
  await expect(
    page.getByText(
      "저장소에서 확인하지 못해 그대로 두는 항목: 종류, 설치와 실행 방법, 상세 소개, 주요 기능, 사용법",
    ),
  ).toBeVisible();
  const rows = await readRows();
  await row(page, "버전").check();
  await renameOnly(page);
  await button(page, "고른 항목 적용").click();
  await applied(page, 1);
  await expectOnly(rows, program.id, ["version"]);
});

test("충돌한 뒤 최신 내용을 읽지 못하면 선택을 남기고, 다시 적용할 수 있다", async ({
  page,
}) => {
  const program = await register(page, { github_url: urlOf(repoName("public")) });
  await reimport(page, program.id);
  await row(page, "한 줄 소개").check();
  await patchElsewhere(page, program, { usage_guide: "다른 곳에서 고친 사용법" });
  const rows = await readRows();

  const address = `**/api/programs/${program.id}`;
  await page.route(address, (route) =>
    route.request().method() === "GET" ? route.abort() : route.fallback(),
  );
  await button(page, "고른 항목 적용").click();
  await expect(page.getByText(/^최신 내용을 불러오지 못했습니다\./)).toBeVisible();
  await expect(row(page, "한 줄 소개")).toBeChecked();
  await page.unroute(address);

  await button(page, "고른 항목 적용").click();
  await expect(page.getByText(/^그 사이에 다른 곳에서 내용이 바뀌었습니다/)).toBeFocused();
  await expect(row(page, "한 줄 소개")).toBeChecked();
  expect(diffRows(rows, await readRows())).toEqual([]);
});

test("적용할 때 프로그램이 지워졌으면 그렇게 알린다", async ({ page }) => {
  const program = await register(page, { github_url: urlOf(repoName("public")) });
  await reimport(page, program.id);
  await row(page, "한 줄 소개").check();
  const removed = await page.request.delete(`/api/programs/${program.id}`, { headers });
  expect(removed.status()).toBe(204);
  await button(page, "고른 항목 적용").click();
  // 잠깐 나왔다가 사라지지 않는지 본다.
  await page.waitForTimeout(1_500);
  await expect(page.getByText("삭제되었거나 볼 수 없는 프로그램입니다.")).toBeVisible();
});

const chooseReadme = (page: Page, text: string) =>
  page
    .locator("[data-kind=readme]")
    .setInputFiles({ name: "README.md", mimeType: "text/markdown", buffer: Buffer.from(text) });

test("README.md로 등록하고, GitHub 주소가 없어도 다시 정리해 고른 항목만 바꾼다", async ({
  page,
}) => {
  test.slow();
  answer.usage_guide = "1. 폴더를 고릅니다.";
  await page.goto("/programs/new");
  await chooseReadme(page, "# 사진 정리");
  await expect(page.getByRole("textbox", { name: "사용법" })).toHaveValue("1. 폴더를 고릅니다.");
  await expect(page.getByRole("textbox", { name: "상세 소개" })).toHaveValue("새 상세");
  await expect(page.getByRole("textbox", { name: "주요 기능" })).toHaveValue("새 기능 하나\n새 기능 둘");
  await page.getByRole("textbox", { name: "버전" }).fill("3.0");
  await page.getByLabel("상태").selectOption({ label: "운영 중" });
  await button(page, "프로그램 등록").click();
  await expect(page.getByRole("heading", { level: 1, name: "사진 정리" })).toBeVisible();
  const id = new URL(page.url()).pathname.split("/").at(-1)!;
  expect(await stored(id)).toMatchObject({
    description: "새 상세",
    usage_guide: "1. 폴더를 고릅니다.",
    install_guide: "새 설치",
    github_url: null,
  });

  Object.assign(answer, { usage_guide: "바뀐 사용법", description: "바뀐 상세", install_guide: null });
  const patches = watchPatches(page);
  await page.getByRole("link", { name: "다시 정리" }).click();
  const rows = await readRows();
  await chooseReadme(page, "# 사진 정리");
  await expect(compared(page)).toHaveText("달라진 항목 2개");
  await expect(compared(page)).toBeFocused();
  await expect(
    page.getByText("README에서 확인하지 못해 그대로 두는 항목: 설치와 실행 방법"),
  ).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);
  expect(diffRows(rows, await readRows())).toEqual([]);
  await row(page, "사용법").check();
  await button(page, "고른 항목 적용").click();
  await applied(page, 1);
  await expectOnly(rows, id, ["usage_guide"]);
  expect(patches.map(({ body }) => Object.keys(body).sort())).toEqual([
    ["expected_updated_at", "usage_guide"],
  ]);

  // ModelDock이 실패하면 까닭만 보여 주고 아무것도 바꾸자고 하지 않는다.
  modelStatus = 500;
  await page.goto(`/programs/${id}/reimport`);
  await chooseReadme(page, "# 사진 정리");
  await expect(page.getByRole("button", { name: "다시 시도" })).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(compared(page)).toHaveCount(0);
});
