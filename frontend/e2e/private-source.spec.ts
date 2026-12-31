import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import {
  type APIRequestContext,
  expect,
  type Locator,
  type Page,
  type Request,
  test,
} from "@playwright/test";

/*
 * 이슈 #20: 비공개 저장소의 동의와 공개 확인을 화면, API, 가짜 GitHub, 가짜 ModelDock 사이에서 본다.
 * 화면의 글만이 아니라 바깥 서버가 실제로 받은 요청과 브라우저가 실제로 보낸 본문을 확인한다.
 */

const headers = { Origin: process.env.E2E_ORIGIN! };
const githubServer = `http://127.0.0.1:${process.env.E2E_GITHUB_PORT}`;
/** server.py의 `FakeGithub.OWNER_TOKEN` */
const OWNER_TOKEN = "github_pat_e2e_owner_0123456789";

const ASK = "동의가 필요합니다. 비공개 저장소의 내용을 보내기 전에 확인해 주세요.";
const FILLED = "초안을 채웠습니다. 내용을 확인한 뒤 등록해 주세요.";
const NO_REPO = "자동 정리를 하지 못했습니다. 저장소가 없거나 볼 권한이 없습니다.";
const NOTE = /비공개 저장소에서 정리한 내용이 들어 있습니다/;
/** 동의한 뒤에만 읽는 것. 읽는 사이에 생긴 커밋을 놓치지 않게 폴더 구조가 먼저다 (#30). */
const CONTENTS = ["git/trees/main", "languages", "readme", "releases/latest"];

interface Read {
  path: string;
  authorization: string | null;
}

let admin: APIRequestContext;
let modelDock: Server;
/** 가짜 ModelDock이 받은 본문 */
let sentToModel: string[];

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const github = (page: Page) => page.getByLabel("GitHub 주소");
const summary = (page: Page) => page.getByLabel("한 줄 소개");
const panel = (page: Page) => page.getByRole("region", { name: "GitHub로 초안 만들기" });
const live = (page: Page) => panel(page).getByRole("status");
const dialogOf = (page: Page) =>
  page.getByRole("dialog", { name: "비공개 저장소의 내용을 공개할까요?" });
const visibilityGroup = (page: Page) => page.getByRole("radiogroup", { name: "공개 범위" });

let serial = 0;
const repoName = (kind: string) => `${kind}-${Date.now()}-${++serial}`;
const urlOf = (name: string) => `https://github.com/example/${name}`;

/** 가짜 GitHub이 이 저장소에 대해 받은 요청 */
async function readsOf(name: string): Promise<Read[]> {
  return (await (await fetch(`${githubServer}/__received/${name}`)).json()) as Read[];
}
const pathsOf = async (name: string) => (await readsOf(name)).map(({ path }) => path);

async function configure(dailyLimit: number, enabled = true) {
  const { port } = modelDock.address() as AddressInfo;
  const response = await admin.put("/api/admin/integrations", {
    data: {
      modeldock: {
        base_url: enabled ? `http://127.0.0.1:${port}` : null,
        model: enabled ? "e2e-model" : null,
        timeout_seconds: 120,
        max_input_chars: 24_000,
      },
      limits: { import_daily_limit: dailyLimit, storage_user_quota_bytes: 2 * 1024 ** 3 },
    },
  });
  expect(response.ok()).toBe(true);
}

async function remainingOf(page: Page) {
  const me = (await (await page.request.get("/api/me")).json()) as {
    imports: { remaining_today: number; daily_limit: number };
  };
  return me.imports;
}

async function statusOf(page: Page, id: string) {
  const job = (await (await page.request.get(`/api/imports/${id}`)).json()) as { status: string };
  return job.status;
}

/** 주소를 넣고 자동 정리를 눌러 작업 ID를 준다. */
async function startImport(page: Page, name: string): Promise<string> {
  await github(page).fill(urlOf(name));
  const answered = page.waitForResponse(
    (response) => response.url().endsWith("/api/imports") && response.status() === 202,
  );
  await button(page, "자동 정리").click();
  const { id } = (await (await answered).json()) as { id: string };
  await expect(page).toHaveURL(new RegExp(`import=${id}$`));
  return id;
}

/** 자동 정리로 양식을 채운다. 비공개 저장소면 화면에서 동의한다. */
async function importRepo(page: Page, name: string): Promise<string> {
  const id = await startImport(page, name);
  if (name.startsWith("private")) await button(page, "동의하고 정리하기").click();
  await expect(live(page)).toHaveText(FILLED);
  return id;
}

/** 자동 정리가 채우지 않는 필수 항목 */
async function choose(page: Page, visibility: string) {
  await page.getByLabel("상태").selectOption({ label: "운영 중" });
  await page.getByRole("radio", { name: visibility }).check();
}

interface Save {
  status: number;
  code: string | undefined;
  body: Record<string, unknown>;
}

/** 브라우저가 프로그램을 저장하려고 보낸 본문과 서버의 답을 차례로 모은다. */
function watchSaves(page: Page): Save[] {
  const saves: Save[] = [];
  const isSave = (request: Request) =>
    ["POST", "PATCH"].includes(request.method()) &&
    /^\/api\/programs(\/[^/]+)?$/.test(new URL(request.url()).pathname);
  page.on("response", async (response) => {
    if (!isSave(response.request())) return;
    const save: Save = {
      status: response.status(),
      code: undefined,
      body: response.request().postDataJSON() as Save["body"],
    };
    saves.push(save);
    if (!response.ok()) {
      save.code = ((await response.json()) as { error: { code: string } }).error.code;
    }
  });
  return saves;
}

const outcomes = (saves: Save[]) => saves.map(({ status, code }) => code ?? status);

async function press(within: Page | Locator, name: string) {
  await within.getByRole("button", { name, exact: true }).click();
}

// 로그인은 IP마다 횟수 제한이 있어 시험마다 하지 않고 파일마다 한 번만 한다.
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
  sentToModel = [];
  modelDock = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      sentToModel.push(body);
      // 저장소마다 다른 답을 주어 값이 어느 저장소의 것인지 알 수 있게 한다.
      const name = /(?:private|public|turning|restricted)-\d+-\d+/.exec(body)?.[0] ?? "?";
      const answer = {
        summary: `${name}의 소개`,
        description: `${name}의 상세`,
        features: [`${name}의 기능`],
        tech_stack: ["Python"],
        install_guide: `${name}의 설치`,
        tags: ["사진"],
        program_type: "local",
      };
      const message = { role: "assistant", content: JSON.stringify(answer) };
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ choices: [{ index: 0, finish_reason: "stop", message }] }));
    });
  });
  await new Promise<void>((resolve) => modelDock.listen(0, "127.0.0.1", resolve));
  await configure(1000);
});

test.afterEach(async () => {
  await configure(20, false);
  await new Promise((resolve) => modelDock.close(resolve));
});

test("동의 전에는 GitHub 기본 정보 한 번뿐이고 ModelDock은 아무것도 받지 않는다", async ({
  page,
}) => {
  const name = repoName("private");
  const { daily_limit: limit, remaining_today: remaining } = await remainingOf(page);
  // 오늘의 마지막 한 번으로 시작해도 동의할 수 있다.
  await configure(limit - remaining + 1);
  await page.goto("/programs/new");
  const id = await startImport(page, name);
  await expect(live(page)).toHaveText(ASK);
  await page.reload();
  await expect(live(page)).toHaveText(ASK);
  // 작업자는 5초마다 할 일을 찾는다. 그동안 더 읽지 않는지 본다.
  await page.waitForTimeout(6_000);
  expect(await statusOf(page, id)).toBe("awaiting_consent");
  expect(await pathsOf(name)).toEqual([""]);
  expect(sentToModel).toEqual([]);
  expect((await remainingOf(page)).remaining_today).toBe(0);
  await expect(summary(page)).toHaveValue("");

  await button(page, "동의하고 정리하기").click();
  await expect(live(page)).toHaveText(FILLED);
  await expect(summary(page)).toHaveValue(`${name}의 소개`);
  expect(await pathsOf(name)).toEqual(["", "", ...CONTENTS]);
  expect(sentToModel).toHaveLength(1);
  expect(sentToModel[0]).toContain("# README");
  expect((await remainingOf(page)).remaining_today).toBe(0);
});

test("동의하지 않으면 바깥으로 더 나가는 요청이 없다", async ({ page }) => {
  const name = repoName("private");
  await page.goto("/programs/new");
  const id = await startImport(page, name);
  const consents: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/consent")) consents.push(request.url());
  });
  await button(page, "동의하지 않고 직접 입력").click();
  await page.waitForTimeout(3_000);
  expect(consents).toEqual([]);
  expect(await statusOf(page, id)).toBe("awaiting_consent");
  expect(await pathsOf(name)).toEqual([""]);
  expect(sentToModel).toEqual([]);
});

test("읽는 도중에 비공개로 바뀌면 보내기 전에 멈추고, 동의한 뒤에 처음부터 다시 읽는다", async ({
  page,
}) => {
  const name = repoName("turning");
  await page.goto("/programs/new");
  await startImport(page, name);
  await expect(live(page)).toHaveText(ASK);
  // 공개일 때 이미 읽었으므로 '아직 읽지 않았다'고 말하지 않는다.
  await expect(panel(page)).not.toContainText("아직 이 자료를 읽거나 보내지 않았습니다");
  await expect(panel(page)).toContainText(
    "동의하기 전에는 이 저장소의 내용을 더 읽거나 보내지 않습니다.",
  );
  const before = ["", ...CONTENTS, ""];
  await page.waitForTimeout(3_000);
  expect(await pathsOf(name)).toEqual(before);
  expect(sentToModel).toEqual([]);

  await button(page, "동의하고 정리하기").click();
  await expect(live(page)).toHaveText(FILLED);
  expect(await pathsOf(name)).toEqual([...before, "", ...CONTENTS]);
  expect(sentToModel).toHaveLength(1);
});

test("본인 토큰으로 볼 수 없으면 안내하고 관리자의 토큰을 쓰지 않는다", async ({ page }) => {
  const putToken = async (client: APIRequestContext, token: string) => {
    const response = await client.put("/api/me/github-token", { headers, data: { token } });
    expect(response.ok()).toBe(true);
  };
  const removeToken = (client: APIRequestContext) =>
    client.delete("/api/me/github-token", { headers });
  const wrongToken = "github_pat_e2e_other_0123456789";
  try {
    await putToken(admin, OWNER_TOKEN);
    await page.goto("/programs/new");

    for (const token of [undefined, wrongToken]) {
      if (token) await putToken(page.request, token);
      const name = repoName("restricted");
      await startImport(page, name);
      await expect(live(page)).toHaveText(NO_REPO);
      expect(await readsOf(name)).toMatchObject([
        { path: "", authorization: token ? `Bearer ${token}` : null },
      ]);
    }

    // 볼 수 있던 저장소도 동의할 때 볼 수 없으면 읽지 않는다.
    await putToken(page.request, OWNER_TOKEN);
    const name = repoName("restricted");
    await startImport(page, name);
    await expect(live(page)).toHaveText(ASK);
    await removeToken(page.request);
    await button(page, "동의하고 정리하기").click();
    await expect(live(page)).toHaveText(NO_REPO);
    expect(await readsOf(name)).toMatchObject([
      { path: "", authorization: `Bearer ${OWNER_TOKEN}` },
      { path: "", authorization: null },
    ]);
    expect(sentToModel).toEqual([]);
  } finally {
    await removeToken(page.request);
    await removeToken(admin);
  }
});

test("다른 탭이 새로 시작해 취소된 작업에는 동의할 수 없고 다시 시도할 수 있다", async ({
  page,
  context,
}) => {
  const name = repoName("private");
  await page.goto("/programs/new");
  const id = await startImport(page, name);
  await expect(live(page)).toHaveText(ASK);
  // 화면이 스스로 다시 읽기 전에 취소된 작업에 동의를 보낸다.
  const started = await context.request.post("/api/imports", {
    headers,
    data: { github_url: urlOf(repoName("public")) },
  });
  expect(started.status()).toBe(202);
  const { id: other } = (await started.json()) as { id: string };
  await expect.poll(() => statusOf(page, other)).toBe("succeeded");

  const refused = page.waitForResponse((response) => response.url().endsWith(`${id}/consent`));
  await button(page, "동의하고 정리하기").click();
  expect((await refused).status()).toBe(409);
  await expect(live(page)).toHaveText(
    "이 작업은 이미 끝났거나 취소되었습니다. 자동 정리를 다시 시작해 주세요.",
  );
  expect(await pathsOf(name)).toEqual([""]);
  await button(page, "다시 시도").click();
  await expect(page).not.toHaveURL(new RegExp(id));
  await expect(live(page)).toHaveText(ASK);
  expect(await pathsOf(name)).toEqual(["", ""]);
});

test("동의의 답을 잃어도 이어서 보고 한 번만 보낸다", async ({ page }) => {
  const name = repoName("private");
  await page.goto("/programs/new");
  await startImport(page, name);
  await expect(live(page)).toHaveText(ASK);
  await page.route(
    "**/consent",
    async (route) => {
      expect((await route.fetch()).status()).toBe(202);
      await route.abort();
    },
    { times: 1 },
  );
  await button(page, "동의하고 정리하기").click();
  await expect(live(page)).toHaveText(FILLED);
  expect(sentToModel).toHaveLength(1);
});

test("등록: 겹치는 주소와 비공개 내용을 차례로 확인받아 모두 함께 보낸다", async ({ page }) => {
  const name = repoName("private");
  const existing = await page.request.post("/api/programs", {
    headers,
    data: {
      name: `먼저 ${name}`,
      type: "local",
      summary: "먼저 있던 프로그램",
      status: "operating",
      github_url: urlOf(name),
    },
  });
  expect(existing.status()).toBe(201);

  await page.goto("/programs/new");
  const id = await importRepo(page, name);
  await expect(visibilityGroup(page)).toHaveAccessibleDescription(NOTE);
  await choose(page, "전체 공개");
  const saves = watchSaves(page);
  await press(page, "프로그램 등록");
  await press(page, "그래도 등록");
  await expect(dialogOf(page)).toContainText("로그인하지 않은 사람도");
  // 묻는 동안에는 먼저 있던 하나뿐이다.
  const list = await page.request.get(`/api/me/programs?size=100`);
  const { items } = (await list.json()) as { items: { name: string }[] };
  expect(items.filter((item) => item.name.includes(name))).toHaveLength(1);
  await press(dialogOf(page), "확인하고 등록");
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();

  expect(outcomes(saves)).toEqual(["DUPLICATE_GITHUB_URL", "PRIVATE_SOURCE_CONFIRM_REQUIRED", 201]);
  const [first, second, third] = saves.map(({ body }) => body);
  expect(first).toMatchObject({ import_job_id: id, visibility: "public" });
  expect(first).not.toHaveProperty("confirm_private_source");
  expect(second).toEqual({ ...first, confirm_duplicate: true });
  expect(third).toEqual({ ...second, confirm_private_source: true });
});

test("수정: 넓힐 때마다 묻고, 묻는 사이 내용이 바뀌면 다시 묻는다", async ({ page }) => {
  test.slow();
  const name = repoName("private");
  await page.goto("/programs/new");
  await importRepo(page, name);
  await choose(page, "비공개");
  const saves = watchSaves(page);
  await press(page, "프로그램 등록");
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  // 비공개로 등록할 때는 묻지 않는다.
  expect(outcomes(saves)).toEqual([201]);
  const detail = page.url();
  const programId = detail.split("/").at(-1)!;
  const read = async () =>
    (await (await page.request.get(`/api/programs/${programId}`)).json()) as {
      visibility: string;
      summary: string;
      updated_at: string;
    };

  await page.goto(`${detail}/edit`);
  await page.getByRole("radio", { name: "회원 공개" }).check();
  await press(page, "저장");
  await expect(dialogOf(page)).toContainText("저장하면 로그인한 회원이");
  expect(await read()).toMatchObject({ visibility: "private" });

  // 대화 상자가 열린 사이에 다른 곳에서 고쳤다.
  const { updated_at } = await read();
  const elsewhere = await page.request.patch(`/api/programs/${programId}`, {
    headers,
    data: { summary: "다른 곳에서 고친 소개", expected_updated_at: updated_at },
  });
  expect(elsewhere.ok()).toBe(true);
  await press(dialogOf(page), "확인하고 저장");
  await expect(dialogOf(page)).toHaveCount(0);
  await expect(page.getByText("그 사이에 다른 곳에서 내용이 바뀌었습니다")).toBeVisible();
  expect(await read()).toMatchObject({ visibility: "private" });
  await press(page, "내 수정을 유지하고 계속");
  await press(page, "저장");
  await press(dialogOf(page), "확인하고 저장");
  await expect(page).toHaveURL(detail);
  expect(await read()).toMatchObject({
    visibility: "members",
    summary: "다른 곳에서 고친 소개",
  });

  // 좁힐 때는 묻지 않고, 다시 넓히면 또 묻는다.
  await page.goto(`${detail}/edit`);
  await page.getByRole("radio", { name: "비공개" }).check();
  await press(page, "저장");
  await expect(page).toHaveURL(detail);
  await page.goto(`${detail}/edit`);
  await page.getByRole("radio", { name: "전체 공개" }).check();
  await press(page, "저장");
  await press(dialogOf(page), "확인하고 저장");
  await expect(page).toHaveURL(detail);
  expect(await read()).toMatchObject({ visibility: "public" });

  const ASKED = "PRIVATE_SOURCE_CONFIRM_REQUIRED";
  expect(outcomes(saves)).toEqual([
    201, ASKED, "EDIT_CONFLICT", ASKED, 200, 200, ASKED, 200,
  ]);
  const confirmed = saves.map(({ body }) => body.confirm_private_source === true);
  expect(confirmed).toEqual([false, false, true, false, true, false, false, true]);
  // 수정 화면에는 아직 자동 정리가 없다 (#21).
  expect(saves.slice(1).every(({ body }) => !("import_job_id" in body))).toBe(true);
});

test("섞어 정리: 비공개 작업이 한 번 채운 양식은 끝까지 비공개 작업을 보내고 묻는다", async ({
  page,
}) => {
  test.slow();
  const saves = watchSaves(page);

  // 비공개 → 고치고 다른 항목으로 옮김 → 공개
  const secret = repoName("private");
  const open = repoName("public");
  await page.goto("/programs/new");
  const secretId = await importRepo(page, secret);
  const description = page.getByRole("textbox", { name: /^상세 소개/ });
  await expect(description).toHaveValue(`${secret}의 상세`);
  await description.fill("비공개 저장소에서 온 글을 고침");
  await page.getByRole("textbox", { name: /^설치와 실행 방법/ }).fill("");
  await page.getByRole("textbox", { name: /^사용법/ }).fill(`${secret}의 설치`);
  await importRepo(page, open);
  await expect(page.getByLabel("이름")).toHaveValue(open);
  await expect(visibilityGroup(page)).toHaveAccessibleDescription(NOTE);
  await choose(page, "전체 공개");
  await press(page, "프로그램 등록");
  await expect(dialogOf(page)).toBeVisible();
  expect(saves.at(-1)!.body).toMatchObject({ import_job_id: secretId, github_url: urlOf(open) });
  await press(dialogOf(page), "취소");

  // 비우거나 새로 써도 바뀌지 않는다.
  await description.fill("직접 새로 쓴 상세");
  await expect(visibilityGroup(page)).toHaveAccessibleDescription(NOTE);
  await description.fill("");
  await expect(visibilityGroup(page)).toHaveAccessibleDescription(NOTE);
  await press(page, "프로그램 등록");
  await press(dialogOf(page), "확인하고 등록");
  await expect(page.getByRole("heading", { level: 1, name: open })).toBeVisible();
  expect(outcomes(saves.slice(-2))).toEqual(["PRIVATE_SOURCE_CONFIRM_REQUIRED", 201]);
  for (const { body } of saves.slice(-2)) {
    expect(body).toMatchObject({ import_job_id: secretId, usage_guide: `${secret}의 설치` });
  }

  // 비공개 → 손대지 않음 → 공개: 비공개 값이 모두 바뀌어도 화면은 알 수 없으므로 묻는다.
  await page.goto("/programs/new");
  const replacedSecretId = await importRepo(page, repoName("private"));
  const replaced = repoName("public");
  await importRepo(page, replaced);
  await expect(summary(page)).toHaveValue(`${replaced}의 소개`);
  await expect(visibilityGroup(page)).toHaveAccessibleDescription(NOTE);
  await choose(page, "전체 공개");
  await press(page, "프로그램 등록");
  await press(dialogOf(page), "확인하고 등록");
  await expect(page.getByRole("heading", { level: 1, name: replaced })).toBeVisible();
  expect(saves.at(-1)).toMatchObject({ status: 201, body: { import_job_id: replacedSecretId } });
  expect(JSON.stringify(saves.at(-1)!.body)).not.toContain("private-");

  // 공개 → 공개: 마지막 작업이고 묻지 않는다.
  await page.goto("/programs/new");
  await importRepo(page, repoName("public"));
  const lastOpen = repoName("public");
  const lastOpenId = await importRepo(page, lastOpen);
  await expect(page.getByLabel("이름")).toHaveValue(lastOpen);
  await expect(visibilityGroup(page)).not.toHaveAccessibleDescription(NOTE);
  await choose(page, "전체 공개");
  await press(page, "프로그램 등록");
  await expect(page.getByRole("heading", { level: 1, name: lastOpen })).toBeVisible();
  expect(saves.at(-1)).toMatchObject({ status: 201, body: { import_job_id: lastOpenId } });

  // 공개 → 고침 → 비공개
  await page.goto("/programs/new");
  await importRepo(page, repoName("public"));
  await summary(page).fill("공개 저장소에서 온 글을 고침");
  const lastSecret = repoName("private");
  const lastSecretId = await importRepo(page, lastSecret);
  await choose(page, "회원 공개");
  await press(page, "프로그램 등록");
  await press(dialogOf(page), "확인하고 등록");
  await expect(page.getByRole("heading", { level: 1, name: lastSecret })).toBeVisible();
  expect(outcomes(saves.slice(-2))).toEqual(["PRIVATE_SOURCE_CONFIRM_REQUIRED", 201]);
  for (const { body } of saves.slice(-2)) expect(body.import_job_id).toBe(lastSecretId);
});
