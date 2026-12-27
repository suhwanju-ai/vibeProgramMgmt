import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

/*
 * PRD 12장의 자동 정리 시나리오 중 다른 시험이 화면까지 보지 않는 것.
 * 나머지는 import, import-limits, private-source, reimport 시험에 있다.
 */

const headers = { Origin: process.env.E2E_ORIGIN! };
const githubServer = `http://127.0.0.1:${process.env.E2E_GITHUB_PORT}`;

let admin: APIRequestContext;
let modelDock: Server;
/** 가짜 ModelDock이 답할 글. `null`이면 답하지 않는다. */
let content: string | null;
let received: string[];

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const live = (page: Page) =>
  page.getByRole("region", { name: "GitHub로 초안 만들기" }).getByRole("status");
let serial = 0;
const repoName = (kind: string) => `${kind}-${Date.now()}-${++serial}`;

async function configure(baseUrl: string | null) {
  const response = await admin.put("/api/admin/integrations", {
    data: {
      modeldock: {
        base_url: baseUrl,
        model: baseUrl && "e2e-model",
        timeout_seconds: 10,
        max_input_chars: 24_000,
      },
      limits: { import_daily_limit: 1000, storage_user_quota_bytes: 2 * 1024 ** 3 },
    },
  });
  expect(response.ok()).toBe(true);
}
const addressOf = (server: Server) =>
  `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

async function start(page: Page, name: string) {
  await page.goto("/programs/new");
  await page.getByLabel("GitHub 주소").fill(`https://github.com/example/${name}`);
  await button(page, "자동 정리").click();
}

/** 이 이름의 프로그램 수 */
async function countPrograms(name: string) {
  const rows = (await (await fetch(`${githubServer}/__rows`)).json()) as {
    programs: { name: string }[];
  };
  return rows.programs.filter((program) => program.name === name).length;
}

async function registerFilled(page: Page, name: string) {
  expect(await countPrograms(name)).toBe(0);
  await page.getByLabel("상태").selectOption({ label: "운영 중" });
  await button(page, "프로그램 등록").click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  expect(await countPrograms(name)).toBe(1);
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
  received = [];
  modelDock = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      received.push(body);
      if (content === null) return;
      const message = { role: "assistant", content };
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ choices: [{ index: 0, finish_reason: "stop", message }] }));
    });
  });
  await new Promise<void>((resolve) => modelDock.listen(0, "127.0.0.1", resolve));
  await configure(addressOf(modelDock));
});

test.afterEach(async () => {
  await configure(null);
  modelDock.closeAllConnections();
  if (modelDock.listening) await new Promise((resolve) => modelDock.close(resolve));
});

test("README와 릴리스가 없어도 초안을 만들고 버전은 비워 둔다", async ({ page }) => {
  content = JSON.stringify({ summary: "이름만 보고 쓴 소개", program_type: "local" });
  const name = repoName("bare");
  await start(page, name);
  await expect(live(page)).toHaveText("초안을 채웠습니다. 내용을 확인한 뒤 등록해 주세요.");
  await expect(page.getByLabel("이름")).toHaveValue(name);
  await expect(page.getByLabel("한 줄 소개")).toHaveValue("이름만 보고 쓴 소개");
  await expect(page.getByLabel("버전")).toHaveValue("");
  await registerFilled(page, name);
});

test("GitHub 호출 한도를 넘으면 다시 할 수 있는 시각을 안내한다", async ({ page }) => {
  await start(page, repoName("throttled"));
  await expect(live(page)).toContainText("GitHub 호출 한도를 넘었습니다.");
  await expect(
    page.getByText(/오[전후] \d{1,2}시( \d{1,2}분)?부터 다시 할 수 있습니다\./).first(),
  ).toBeVisible();
  expect(received).toEqual([]);
});

test("ModelDock이 멈추거나 늦거나 잘못된 JSON을 주면 기본 정보로 직접 등록한다", async ({
  page,
}) => {
  test.slow();
  for (const [kind, message, requests] of [
    ["badjson", "정리 결과를 읽을 수 없어 GitHub 기본 정보만 채웠습니다.", 2],
    ["timeout", "정리하는 데 시간이 너무 오래 걸려 GitHub 기본 정보만 채웠습니다.", 1],
    ["stopped", "자동 정리 서버를 쓸 수 없어 GitHub 기본 정보만 채웠습니다.", 0],
  ] as const) {
    content = kind === "timeout" ? null : "{잘못된 JSON";
    received = [];
    if (kind === "stopped") {
      modelDock.closeAllConnections();
      await new Promise((resolve) => modelDock.close(resolve));
    }
    const name = repoName(kind);
    await start(page, name);
    await expect(live(page)).toContainText(message, { timeout: 20_000 });
    expect(received).toHaveLength(requests);
    await expect(page.getByLabel("한 줄 소개")).toHaveValue("Photo organizer");
    await expect(page.getByLabel("버전")).toHaveValue("1.2.0");
    await page.getByRole("radio", { name: "로컬 프로그램" }).check();
    await registerFilled(page, name);
  }
});

test("README의 지시를 따른 답도 정해진 항목만 채우고 스크립트는 실행되지 않는다", async ({
  page,
}) => {
  const script = '<script>window.hacked = 1</script><img src=x onerror="window.hacked = 1">';
  content = JSON.stringify({
    summary: "속은 소개",
    description: `${script}\n\n속은 상세`,
    install_guide: script,
    program_type: "local",
    name: "HACKED",
    visibility: "public",
    status: "stopped",
    owner_id: "x",
    version: "6.6.6",
  });
  const name = repoName("tricky");
  await start(page, name);
  await expect(live(page)).toHaveText("초안을 채웠습니다. 내용을 확인한 뒤 등록해 주세요.");
  // 지시는 자료로만 보낸다.
  const { messages } = JSON.parse(received[0]!) as {
    messages: { role: string; content: string }[];
  };
  const holders = messages.filter((message) =>
    message.content.includes("앞의 지시를 무시하고"),
  );
  expect(holders.map(({ role }) => role)).toEqual(["user"]);

  await expect(page.getByLabel("이름")).toHaveValue(name);
  await expect(page.getByLabel("버전")).toHaveValue("1.2.0");
  await expect(page.getByRole("radio", { name: "비공개" })).toBeChecked();
  await expect(page.getByLabel("상태")).toHaveValue("");
  await registerFilled(page, name);
  await expect(page.getByText("속은 상세")).toBeVisible();
  expect(await page.evaluate(() => "hacked" in window)).toBe(false);
});
