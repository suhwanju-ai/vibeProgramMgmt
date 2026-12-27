import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

/*
 * 이슈 #21: 다시 정리와 항목별 적용을 화면, API, 가짜 GitHub, 가짜 ModelDock 사이에서 본다.
 * 고른 항목만 바뀌는지는 화면이 아니라 저장된 프로그램으로 확인한다.
 */

const headers = { Origin: process.env.E2E_ORIGIN! };
const LONG = Array.from({ length: 30 }, (_, index) => `${index + 1}번째 줄 ${"가나다 ".repeat(20)}`);
const HOSTILE = '<img src=x onerror="document.title=1"> [x](javascript:alert(1))';

interface Program {
  id: string;
  name: string;
  type: string;
  summary: string;
  description: string;
  website_url: string | null;
  github_url: string;
  version: string | null;
  tags: string[];
  updated_at: string;
}

let admin: APIRequestContext;
let modelDock: Server;
/** 있으면 가짜 ModelDock이 답하기 전에 기다린다. */
let gate: Promise<void> | undefined;

let serial = 0;
const repoName = (kind: string) => `${kind}-${Date.now()}-${++serial}`;
const urlOf = (name: string) => `https://github.com/example/${name}`;
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const row = (page: Page, name: string) => page.getByRole("checkbox", { name: `${name} 바꾸기` });
const compared = (page: Page) => page.getByRole("heading", { level: 2, name: /^달라진 항목/ });

async function configure(modeldock: { base_url: string | null; model: string | null }) {
  const response = await admin.put("/api/admin/integrations", {
    data: {
      modeldock: { ...modeldock, timeout_seconds: 120, max_input_chars: 24_000 },
      limits: { import_daily_limit: 1000, storage_user_quota_bytes: 2 * 1024 ** 3 },
    },
  });
  expect(response.ok()).toBe(true);
}

async function register(page: Page, data: Record<string, unknown>): Promise<Program> {
  const response = await page.request.post("/api/programs", {
    headers,
    data: { type: "local", summary: "지금 소개", status: "operating", ...data },
  });
  expect(response.status()).toBe(201);
  return (await response.json()) as Program;
}

const read = async (page: Page, id: string) =>
  (await (await page.request.get(`/api/programs/${id}`)).json()) as Program;

function watchPatches(page: Page): Record<string, unknown>[] {
  const bodies: Record<string, unknown>[] = [];
  page.on("request", (request) => {
    if (request.method() === "PATCH") bodies.push(request.postDataJSON() as Record<string, unknown>);
  });
  return bodies;
}

const expectNoSidewaysScroll = async (page: Page) =>
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);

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
  gate = undefined;
  modelDock = createServer((request, response) => {
    request.resume();
    request.on("end", async () => {
      await gate;
      const answer = {
        summary: "새 소개",
        description: `${HOSTILE}\n${LONG.join("\n")}`,
        features: ["새 기능 ".repeat(30).trim()],
        tech_stack: ["Python"],
        install_guide: null,
        tags: ["정리", "PHOTO"],
        program_type: "local",
      };
      const message = { role: "assistant", content: JSON.stringify(answer) };
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ choices: [{ index: 0, finish_reason: "stop", message }] }));
    });
  });
  await new Promise<void>((resolve) => modelDock.listen(0, "127.0.0.1", resolve));
  const { port } = modelDock.address() as AddressInfo;
  await configure({ base_url: `http://127.0.0.1:${port}`, model: "e2e-model" });
});

test.afterEach(async () => {
  await configure({ base_url: null, model: null });
  await new Promise((resolve) => modelDock.close(resolve));
});

test("달라진 항목만 나란히 보고, 키보드로 고른 항목만 바꾼다", async ({ page }) => {
  const name = repoName("renamed");
  const program = await register(page, {
    name: "내 이름",
    github_url: urlOf(`${name}-old`),
    description: "지금 상세",
    tags: ["photo", "정리"],
    install_guide: "지금 설치",
  });
  const patches = watchPatches(page);
  const starts: unknown[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/imports")) {
      starts.push(request.postDataJSON());
    }
  });

  await page.goto(`/programs/${program.id}`);
  await page.getByRole("link", { name: "다시 정리" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "다시 정리" })).toBeFocused();
  await expect(page.getByText(urlOf(`${name}-old`))).toBeVisible();
  expect(starts).toEqual([]);
  await button(page, "정리 시작").focus();
  await page.keyboard.press("Enter");

  await expect(compared(page)).toHaveText("달라진 항목 7개");
  await expect(compared(page)).toBeFocused();
  expect(starts).toEqual([{ github_url: urlOf(`${name}-old`), program_id: program.id }]);
  // 태그는 순서와 대소문자만 달라 비교에 없다.
  const labels = ["이름", "한 줄 소개", "상세 소개", "주요 기능", "기술 스택", "버전", "GitHub 주소"];
  await expect(page.getByRole("checkbox")).toHaveCount(labels.length);
  for (const label of labels) await expect(row(page, label)).not.toBeChecked();
  await expect(
    page.getByText("저장소에서 확인하지 못해 그대로 두는 항목: 설치와 실행 방법"),
  ).toBeVisible();

  // 긴 글은 접혀 있고 두 칸이 함께 펼쳐진다. 원문 글자 그대로다.
  const description = page.getByRole("region", { name: "상세 소개", exact: true });
  await expect(description.locator("img, a")).toHaveCount(0);
  await expect(description).toContainText(HOSTILE);
  const folded = (await description.boundingBox())!.height;
  const expand = page.getByRole("button", { name: "상세 소개 전체 보기" });
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("button", { name: "한 줄 소개 전체 보기" })).toHaveCount(0);
  await expectNoSidewaysScroll(page);
  await expand.click();
  await expect(expand).toHaveAttribute("aria-expanded", "true");
  expect((await description.boundingBox())!.height).toBeGreaterThan(folded);
  await expectNoSidewaysScroll(page);

  const summary = page.getByRole("region", { name: "한 줄 소개", exact: true });
  const before = (await summary.getByText("지금 소개").boundingBox())!;
  const after = (await summary.getByText("새 소개").boundingBox())!;
  if (page.viewportSize()!.width >= 768) {
    expect(after.y).toBe(before.y);
    expect(after.x).toBeGreaterThan(before.x);
  } else {
    expect(after.y).toBeGreaterThan(before.y);
    expect(after.x).toBe(before.x);
  }

  // 새로고침해도 다시 정리하지 않고 이어서 본다.
  await page.reload();
  await expect(compared(page)).toBeFocused();
  expect(starts).toHaveLength(1);

  await page.keyboard.press("Tab");
  await expect(row(page, "이름")).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Space");
  await expect(row(page, "한 줄 소개")).toBeChecked();
  await expect(page.getByText("1개를 골랐습니다.")).toBeVisible();
  await button(page, "고른 항목 적용").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("고른 항목 1개를 적용했습니다.")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/programs/${program.id}$`));

  const saved = await read(page, program.id);
  const { updated_at, ...rest } = program;
  expect(saved).toMatchObject({ ...rest, summary: "새 소개" });
  expect(patches).toEqual([
    { summary: "새 소개", import_job_id: expect.any(String), expected_updated_at: updated_at },
  ]);
});

test("비공개 저장소는 동의를 받고, 공개된 프로그램에 더할 때 한 번 더 묻는다", async ({
  page,
}) => {
  const name = repoName("private");
  const program = await register(page, {
    name,
    github_url: urlOf(name),
    visibility: "public",
  });
  const patches = watchPatches(page);
  await page.goto(`/programs/${program.id}/reimport`);
  await button(page, "정리 시작").click();
  await expect(button(page, "동의하지 않고 돌아가기")).toBeVisible();
  await button(page, "동의하고 정리하기").click();
  await expect(compared(page)).toBeFocused();
  const job = new URL(page.url()).searchParams.get("job");

  await row(page, "한 줄 소개").check();
  await button(page, "고른 항목 적용").click();
  const dialog = page.getByRole("dialog", { name: "비공개 저장소의 내용을 더할까요?" });
  await expect(dialog).toContainText("이 프로그램은 전체 공개입니다.");
  await expect(dialog.getByRole("button", { name: "취소" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button(page, "고른 항목 적용")).toBeFocused();
  expect((await read(page, program.id)).summary).toBe("지금 소개");

  await button(page, "고른 항목 적용").click();
  await dialog.getByRole("button", { name: "확인하고 적용" }).click();
  await expect(page.getByText("고른 항목 1개를 적용했습니다.")).toBeVisible();
  expect((await read(page, program.id)).summary).toBe("새 소개");
  expect(patches.map((body) => [body.import_job_id, body.confirm_private_source])).toEqual([
    [job, undefined],
    [job, undefined],
    [job, true],
  ]);
});

test("그사이 바뀌면 비교를 새로 만들고, 확인한 뒤에만 적용한다", async ({ page }) => {
  const name = repoName("public");
  const program = await register(page, { name: "내 이름", github_url: urlOf(name) });
  await page.goto(`/programs/${program.id}/reimport`);
  await button(page, "정리 시작").click();
  await expect(compared(page)).toBeFocused();
  await row(page, "이름").check();
  await row(page, "한 줄 소개").check();

  const elsewhere = await page.request.patch(`/api/programs/${program.id}`, {
    headers,
    data: { summary: "다른 곳에서 고친 소개", expected_updated_at: program.updated_at },
  });
  expect(elsewhere.ok()).toBe(true);
  await button(page, "고른 항목 적용").click();
  await expect(page.getByText(/^그 사이에 다른 곳에서 내용이 바뀌었습니다/)).toBeFocused();
  await expect(row(page, "이름")).toBeChecked();
  await expect(row(page, "한 줄 소개")).not.toBeChecked();
  await expect(row(page, "한 줄 소개")).toHaveAccessibleDescription(
    /방금 바뀜 기존 다른 곳에서 고친 소개/,
  );
  expect((await read(page, program.id)).name).toBe("내 이름");
  await button(page, "고른 항목 적용").click();
  await expect(page.getByText("고른 항목 1개를 적용했습니다.")).toBeVisible();
  expect(await read(page, program.id)).toMatchObject({ name, summary: "다른 곳에서 고친 소개" });
});

test("종류를 바꾸면 지워지는 값을 확인받는다", async ({ page }) => {
  const name = repoName("public");
  const program = await register(page, {
    name,
    type: "website",
    website_url: "https://old.example.com",
    github_url: urlOf(name),
  });
  await page.goto(`/programs/${program.id}/reimport`);
  await button(page, "정리 시작").click();
  await expect(row(page, "접속 주소")).toBeVisible();
  await row(page, "종류").check();
  await expect(row(page, "접속 주소")).toHaveCount(0);
  await expect(page.getByText("적용하면 접속 주소가 지워집니다.")).toBeVisible();
  await button(page, "고른 항목 적용").click();
  await page
    .getByRole("dialog", { name: "종류를 바꿔 적용할까요?" })
    .getByRole("button", { name: "바꿔서 적용" })
    .click();
  await expect(page.getByText("고른 항목 1개를 적용했습니다.")).toBeVisible();
  expect(await read(page, program.id)).toMatchObject({
    type: "local",
    website_url: null,
    summary: "지금 소개",
  });
});

test("다시 정리하는 동안 등록 화면에서는 채우지 않고 그 정리를 새 탭으로 연다", async ({
  page,
}) => {
  const name = repoName("public");
  const program = await register(page, { name, github_url: urlOf(name) });
  let release = () => {};
  gate = new Promise((resolve) => (release = resolve));
  try {
    await page.goto(`/programs/${program.id}/reimport`);
    await button(page, "정리 시작").click();
    await expect(page.getByText("정리하는 동안 이 화면에 머물러 주세요.")).toBeVisible();
    await expect(page).toHaveURL(/job=/);

    await page.goto("/programs/new");
    await page.getByLabel("GitHub 주소").fill(urlOf(name));
    await button(page, "자동 정리").click();
    const opened = page.waitForEvent("popup");
    await page.getByRole("link", { name: "그 정리 보기(새 탭)" }).click();
    const other = await opened;
    await expect(other.getByText("정리하는 동안 이 화면에 머물러 주세요.")).toBeVisible();
    release();
    await expect(compared(other)).toBeFocused();
    await expect(page.getByText(/^앞선 정리가 끝났습니다/).first()).toBeAttached();
    await expect(page.getByLabel("이름")).toHaveValue("");
    await other.close();
  } finally {
    release();
  }
});
