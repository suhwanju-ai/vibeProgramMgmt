import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import {
  type Browser,
  type BrowserContext,
  expect,
  type Page,
  test,
  type TestInfo,
} from "@playwright/test";

/*
 * 이슈 #25: 가입부터 삭제까지 한 번에 이어지는 전체 흐름.
 * 기능마다의 자세한 경우는 다른 시험이 본다. 여기서는 앞 단계의 결과를 다음 단계가 그대로 쓰고,
 * 준비와 조작을 API로 대신하지 않는다. API는 저장된 값을 확인할 때와 끝난 뒤 되돌릴 때만 부른다.
 */

const adminPassword = process.env.E2E_PASSWORD!;
const adminEmail = process.env.E2E_ADMIN_EMAIL!;
const origin = process.env.E2E_ORIGIN!;
/** 가짜 GitHub의 `restricted` 저장소를 볼 수 있는 토큰 (server.py) */
const OWNER_TOKEN = "github_pat_e2e_owner_0123456789";
const MODEL_KEY = "full-flow-model-key-7f3a";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const zip = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), Buffer.alloc(50_000, "flow")]);

const draft = {
  summary: "사진을 날짜별로 정리하는 도구",
  description: "## 소개\n\n촬영한 날짜로 폴더를 만듭니다.",
  features: ["날짜별 폴더 만들기", "중복 사진 찾기"],
  tech_stack: ["Python"],
  install_guide: "압축을 풀고 실행합니다.",
  tags: ["사진"],
  program_type: "local",
};

const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const link = (page: Page, name: string) => page.getByRole("link", { name, exact: true });
const importStatus = (page: Page) =>
  page.getByRole("region", { name: "GitHub로 초안 만들기" }).getByRole("status");

let modelDock: Server;
/** 가짜 ModelDock의 답 */
let answer: Record<string, unknown>;
let modelRequests: { authorization: string | undefined; body: string }[];
const contexts: BrowserContext[] = [];

test.beforeEach(async () => {
  answer = draft;
  modelRequests = [];
  modelDock = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      modelRequests.push({ authorization: request.headers.authorization, body });
      const message = { role: "assistant", content: JSON.stringify(answer) };
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ choices: [{ index: 0, finish_reason: "stop", message }] }));
    });
  });
  await new Promise<void>((resolve) => modelDock.listen(0, "127.0.0.1", resolve));
});

/** 중간에 실패해도 다른 시험이 쓰는 설정을 되돌린다. */
test.afterEach(async ({ playwright }) => {
  const admin = await playwright.request.newContext({
    baseURL: origin,
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: { Origin: origin },
    storageState: { cookies: [], origins: [] },
  });
  await admin.post("/api/auth/login", { data: { email: adminEmail, password: adminPassword } });
  const restored = await admin.put("/api/admin/integrations", {
    data: {
      modeldock: {
        base_url: null,
        model: null,
        api_key: null,
        timeout_seconds: 120,
        max_input_chars: 24_000,
      },
      limits: { import_daily_limit: 20, storage_user_quota_bytes: 2 * 1024 ** 3 },
    },
  });
  await admin.dispose();
  await Promise.all(contexts.splice(0).map((context) => context.close()));
  modelDock.closeAllConnections();
  await new Promise((resolve) => modelDock.close(resolve));
  expect(restored.ok()).toBe(true);
});

async function openVisitor(browser: Browser, { project }: TestInfo, problems: string[]) {
  const context = await browser.newContext({
    baseURL: project.use.baseURL,
    viewport: project.use.viewport,
    ignoreHTTPSErrors: true,
    locale: "ko-KR",
    storageState: { cookies: [], origins: [] },
    // 가입은 IP마다 1시간에 5번뿐이고 다른 시험이 이미 쓴다. 운영의 Caddy처럼 다른 IP로 알린다.
    extraHTTPHeaders: { "X-Forwarded-For": `10.25.0.${project.name === "360px" ? 1 : 2}` },
  });
  contexts.push(context);
  const page = await context.newPage();
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) problems.push(message.text());
  });
  return page;
}

async function expectFits(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, page.url()).toBeLessThanOrEqual(0);
}

async function openMenu(page: Page, name: string, title = name) {
  const menu = page.getByRole("navigation", { name: "주 메뉴" });
  const target = menu.getByRole("link", { name, exact: true });
  const isMemberMenu = ["프로그램", "내 프로그램", "내 설정"].includes(name);
  if (page.viewportSize()!.width < 768 && !isMemberMenu) await button(page, "관리").click();
  await target.click();
  await expect(heading(page, title)).toBeFocused();
  await expectFits(page);
}

async function submitLogin(page: Page, email: string, password: string) {
  await page.getByLabel("이메일").fill(email);
  await page.getByRole("textbox", { name: "비밀번호" }).fill(password);
  await button(page, "로그인").click();
}

async function pick(page: Page, name: string, files: { name: string; buffer: Buffer }[]) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name }).click();
  await (await chooser).setFiles(
    files.map((file) => ({ ...file, mimeType: "application/octet-stream" })),
  );
}

async function search(page: Page, words: string, count: number) {
  await page.getByRole("searchbox", { name: "이름 또는 한 줄 소개 검색" }).fill(words);
  await expect(page).toHaveURL(new RegExp(`[?&]q=${encodeURIComponent(words)}`));
  await expect(
    page.getByText(count > 0 ? `프로그램 ${count}개` : "조건에 맞는 프로그램이 없습니다.", {
      exact: true,
    }),
  ).toBeVisible();
}

test("가입, 승인, 자동 정리, 공개, 내려받기, 다시 정리, 관리, 삭제가 한 번에 이어진다", async ({
  browser,
}, testInfo) => {
  test.setTimeout(180_000);
  const width = testInfo.project.name;
  const run = `흐름${width}${Date.now()}`;
  const email = `flow-${width}-${Date.now()}@example.com`;
  const memberName = `흐름 회원 ${width}`;
  const member = `${memberName}(${email})`;
  const repo = `restricted-flow-${width}-${Date.now()}`;
  const repoUrl = `https://github.com/example/${repo}`;
  const category = `${run} 분류`;
  const name = `${run} 사진 정리`;
  const problems: string[] = [];
  let password = randomUUID();

  const page = await openVisitor(browser, testInfo, problems);
  const visitor = await openVisitor(browser, testInfo, problems);
  const admin = await openVisitor(browser, testInfo, problems);

  await test.step("U-1, U-3: 가입하고, 승인 전에는 로그인할 수 없다", async () => {
    await page.goto("/");
    await expect(heading(page, "프로그램")).toBeVisible();
    await link(page, "가입").click();
    // 옮기기 전 화면의 `이름 또는 한 줄 소개 검색`에 쓰지 않게 한다.
    await expect(heading(page, "가입 신청")).toBeVisible();
    await page.getByLabel("이름").fill(memberName);
    await page.getByLabel("이메일").fill(email);
    await page.getByRole("textbox", { name: "비밀번호" }).fill(password);
    await expectFits(page);
    await button(page, "가입 신청").click();
    await expect(heading(page, "가입 신청을 받았습니다")).toBeVisible();
    await link(page, "로그인 화면으로").click();
    await submitLogin(page, email, password);
    await expect(heading(page, "승인을 기다리고 있습니다")).toBeVisible();
    await expectFits(page);
  });

  await test.step("M-1, M-3, M-4: 관리자가 승인하고, 분류를 만들고, ModelDock을 연결한다", async () => {
    await admin.goto("/login");
    await submitLogin(admin, adminEmail, adminPassword);
    await expect(heading(admin, "프로그램")).toBeVisible();
    await openMenu(admin, "회원 관리");
    await admin.getByRole("searchbox").fill(email);
    // 검색이 늦게 적용되면 조건이 바뀌어 승인 알림이 사라진다.
    await expect(admin).toHaveURL(/[?&]q=flow-/);
    await button(admin, `${member} 승인`).click();
    await button(admin, "승인").click();
    await expect(admin.getByText(`${memberName}님(${email})의 가입을 승인했습니다.`)).toBeVisible();

    await openMenu(admin, "분류 관리");
    await admin.getByLabel("분류 이름").fill(category);
    await button(admin, "추가").click();
    await expect(admin.getByText(`${category} 분류를 추가했습니다.`)).toBeVisible();

    await openMenu(admin, "연동과 한도", "연동과 한도 설정");
    const { port } = modelDock.address() as AddressInfo;
    await admin.getByLabel("ModelDock 주소").fill(`http://127.0.0.1:${port}`);
    await admin.getByLabel("모델 이름").fill("flow-model");
    await admin.getByRole("radio", { name: "새 키 입력" }).check();
    await admin.getByRole("textbox", { name: "새 API 키" }).fill(MODEL_KEY);
    await button(admin, "연결 시험").click();
    await expect(admin.getByText(/^연결되었습니다\./)).toBeVisible();
    await button(admin, "ModelDock 연결 저장").click();
    await expect(admin.getByText("저장했습니다.")).toBeVisible();
    await expect(admin.getByText(/^등록됨 · 끝 4자리 7f3a · /)).toBeVisible();
    await expectFits(admin);
    modelRequests = [];
  });

  await test.step("U-2, G-7: 로그인하고 본인의 GitHub 토큰을 등록한다", async () => {
    await button(page, "로그인 화면으로").click();
    await submitLogin(page, email, password);
    await expect(heading(page, "프로그램")).toBeVisible();
    await openMenu(page, "내 설정");
    await page.getByRole("textbox", { name: "GitHub 토큰" }).fill(OWNER_TOKEN);
    await button(page, "토큰 등록").click();
    await expect(page.getByText("토큰을 등록했습니다.")).toBeVisible();
    await expect(page.getByText(/^등록됨 · 끝 4자리 6789 · /)).toBeVisible();
    expect(await page.content()).not.toContain(OWNER_TOKEN);
  });

  await test.step("G-1, G-4, G-5, G-8: 비공개 저장소를 동의한 뒤 정리한다", async () => {
    await openMenu(page, "내 프로그램");
    await link(page, "프로그램 등록").first().click();
    await expect(heading(page, "프로그램 등록")).toBeFocused();
    await page.getByLabel("GitHub 주소").fill(`${repoUrl}.git`);
    await button(page, "자동 정리").click();
    await expect(importStatus(page)).toContainText("동의가 필요합니다.");
    expect(modelRequests).toHaveLength(0);
    await expectFits(page);
    await button(page, "동의하고 정리하기").click();
    await expect(importStatus(page)).toHaveText(
      "초안을 채웠습니다. 내용을 확인한 뒤 등록해 주세요.",
    );
    expect(modelRequests.map(({ authorization }) => authorization)).toEqual([
      `Bearer ${MODEL_KEY}`,
    ]);
    await expect(page.getByLabel("이름")).toHaveValue(repo);
    await expect(page.getByLabel("한 줄 소개")).toHaveValue(draft.summary);
    await expect(page.getByLabel("버전")).toHaveValue("1.2.0");
    await expect(page.getByRole("radio", { name: "로컬 프로그램" })).toBeChecked();
    const mine = (await (await page.request.get("/api/me/programs")).json()) as { total: number };
    expect(mine.total).toBe(0);
  });

  let path = "";
  await test.step("P-3, P-4: 초안을 고치고 파일과 함께 비공개로 등록한다", async () => {
    await page.getByLabel("이름").fill(name);
    await page.getByLabel("상태").selectOption({ label: "운영 중" });
    await expect(page.getByRole("radio", { name: "비공개" })).toBeChecked();
    await page.getByRole("checkbox", { name: "Windows" }).check();
    await page.getByLabel("분류", { exact: true }).selectOption({ label: category });
    await pick(page, "아이콘 고르기", [{ name: "icon.png", buffer: png }]);
    await pick(page, "스크린샷 추가", [{ name: "1.png", buffer: png }]);
    await pick(page, "설치 파일 추가", [{ name: "사진정리.zip", buffer: zip }]);
    await expectFits(page);
    await button(page, "프로그램 등록").click();
    await expect(page.getByText("프로그램을 등록하고 파일 3개를 올렸습니다.")).toBeVisible();
    await expect(heading(page, name)).toBeVisible();
    await expect(page.getByText("촬영한 날짜로 폴더를 만듭니다.")).toBeVisible();
    await expectFits(page);
    path = new URL(page.url()).pathname;
  });

  await test.step("비공개는 방문자의 검색과 상세에 없다", async () => {
    await visitor.goto("/");
    await search(visitor, run, 0);
    await visitor.goto(path);
    await expect(heading(visitor, "페이지를 찾을 수 없습니다")).toBeVisible();
    await expectFits(visitor);
  });

  await test.step("P-2, P-4: 전체 공개로 바꾸면 비공개 저장소의 내용인지 확인받는다", async () => {
    await link(page, "수정").click();
    await page.getByRole("radio", { name: "전체 공개" }).check();
    await button(page, "저장").click();
    const dialog = page.getByRole("dialog", { name: "비공개 저장소의 내용을 공개할까요?" });
    await expect(dialog).toBeVisible();
    await expectFits(page);
    await dialog.getByRole("button", { name: "확인하고 저장" }).click();
    await expect(page.getByText("저장했습니다.")).toBeVisible();
  });

  await test.step("L-1~L-3, D-1, D-2: 방문자가 찾아서 보고 내려받는다", async () => {
    await visitor.goto("/");
    await search(visitor, run, 1);
    if (width === "360px") await visitor.getByRole("button", { name: /^필터/ }).click();
    await visitor.getByLabel("종류").selectOption({ label: "로컬 프로그램" });
    await visitor.getByLabel("분류", { exact: true }).selectOption({ label: category });
    await expect(button(visitor, `분류: ${category} 조건 지우기`)).toBeVisible();
    await expect(visitor.getByText("프로그램 1개", { exact: true })).toBeVisible();
    await expectFits(visitor);
    await link(visitor, name).click();
    await expect(heading(visitor, name)).toBeFocused();
    await expect(visitor.getByText(draft.summary)).toBeVisible();
    await expect(visitor.getByRole("definition").filter({ hasText: memberName })).toBeVisible();
    const screenshot = visitor.getByAltText(`${name} 스크린샷 1`);
    await screenshot.scrollIntoViewIfNeeded();
    await expect
      .poll(() => screenshot.evaluate((element: HTMLImageElement) => element.naturalWidth))
      .toBeGreaterThan(0);
    await expect(
      visitor.getByText(createHash("sha256").update(zip).digest("hex")),
    ).toBeVisible();
    await expectFits(visitor);
    const downloading = visitor.waitForEvent("download");
    await link(visitor, "다운로드").click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe("사진정리.zip");
    expect((await readFile(await download.path())).equals(zip)).toBe(true);
    await expect(link(visitor, "수정")).toHaveCount(0);
  });

  await test.step("G-6: 다시 정리해 고른 항목만 바꾼다", async () => {
    answer = { ...draft, summary: "다시 정리한 소개", features: ["새 기능"], tags: ["앨범"] };
    const read = async () =>
      (await (await page.request.get(`/api${path}`)).json()) as Record<string, unknown>;
    const before = await read();
    await link(page, "다시 정리").click();
    await button(page, "정리 시작").click();
    await button(page, "동의하고 정리하기").click();
    await expect(
      page.getByRole("heading", { level: 2, name: /^달라진 항목/ }),
    ).toHaveText("달라진 항목 4개"); // 이름, 한 줄 소개, 주요 기능, 태그
    await expectFits(page);
    await page.getByRole("checkbox", { name: "한 줄 소개 바꾸기" }).check();
    await button(page, "고른 항목 적용").click();
    await button(page, "확인하고 적용").click();
    await expect(page.getByText("고른 항목 1개를 적용했습니다.")).toBeVisible();
    const after = await read();
    expect(after).toEqual({
      ...before,
      summary: "다시 정리한 소개",
      updated_at: after.updated_at,
    });
  });

  await test.step("P-1, D-2: 웹사이트와 앱을 직접 등록한다", async () => {
    for (const [type, title, field, url, action] of [
      ["웹사이트", `${run} 웹`, "접속 주소", "https://web.example.com/start", /^바로 가기/],
      [
        "앱",
        `${run} 앱`,
        "Google Play 주소",
        "https://play.google.com/store/apps/details?id=com.example.flow",
        /^Google Play로 이동/,
      ],
    ] as const) {
      await page.goto("/programs/new");
      await page.getByRole("radio", { name: type, exact: true }).check();
      await page.getByLabel("이름").fill(title);
      await page.getByLabel("한 줄 소개").fill("직접 쓴 소개");
      await page.getByLabel("상태").selectOption({ label: "개발 중" });
      await page.getByRole("radio", { name: "회원 공개" }).check();
      await page.getByRole("textbox", { name: field }).fill(url);
      await button(page, "프로그램 등록").click();
      await expect(heading(page, title)).toBeVisible();
      await expect(page.getByRole("link", { name: action })).toHaveAttribute("href", url);
      await expectFits(page);
    }
    // 회원 공개는 방문자에게 보이지 않고 다른 회원에게는 보인다.
    await visitor.goto("/");
    await search(visitor, run, 1);
    await openMenu(page, "내 프로그램");
    await search(page, run, 3);
  });

  await test.step("U-5: 관리자가 만든 링크로 비밀번호를 바꾼다", async () => {
    await openMenu(admin, "회원 관리");
    await admin.getByRole("searchbox").fill(email);
    await button(admin, `${member} 재설정 링크`).click();
    await button(admin, "링크 만들기").click();
    const url = await admin.getByRole("textbox", { name: "재설정 링크" }).inputValue();
    await button(admin, "닫기").click();
    password = randomUUID();
    await visitor.goto(url);
    await visitor.getByRole("textbox", { name: "새 비밀번호" }).fill(password);
    await visitor.getByRole("button", { name: /저장/ }).click();
    await expect(heading(visitor, "로그인")).toBeVisible();
    await expect(visitor.getByText(/^비밀번호를 바꿨습니다\./)).toBeVisible();
    // 이전 로그인은 끝난다. 새 비밀번호로 이어서 쓴다.
    await page.goto("/my/programs");
    await expect(heading(page, "로그인")).toBeVisible();
    await submitLogin(page, email, password);
    await expect(heading(page, "내 프로그램")).toBeVisible();
  });

  await test.step("U-7, M-1: 정지하면 로그인과 공개가 막히고, 풀면 돌아온다", async () => {
    await button(admin, `${member} 정지`).click();
    await button(admin, "정지").click();
    await expect(admin.getByText(`${memberName}님(${email})을 정지했습니다.`)).toBeVisible();
    await visitor.goto(path);
    await expect(heading(visitor, "페이지를 찾을 수 없습니다")).toBeVisible();
    await page.reload();
    await expect(heading(page, "로그인")).toBeVisible();
    await submitLogin(page, email, password);
    await expect(page.getByText("정지된 계정입니다. 관리자에게 문의해 주세요.")).toBeVisible();

    await button(admin, `${member} 정지 해제`).click();
    await button(admin, "정지 해제").click();
    await expect(admin.getByText(/의 정지를 해제했습니다\.$/)).toBeVisible();
    await visitor.reload();
    await expect(heading(visitor, name)).toBeVisible();
    await submitLogin(page, email, password);
    await expect(heading(page, "내 프로그램")).toBeVisible();
  });

  await test.step("M-2: 관리자가 회원의 프로그램을 고치고 지운다", async () => {
    await openMenu(admin, "프로그램 관리");
    await search(admin, run, 3);
    await link(admin, `${run} 웹 수정`).click();
    // 넓은 화면에서는 목록에도 `상태`가 있어 수정 화면을 기다린다.
    await expect(heading(admin, "프로그램 수정")).toBeFocused();
    await admin.getByLabel("상태").selectOption({ label: "중단" });
    await button(admin, "저장").click();
    await expect(heading(admin, `${run} 웹`)).toBeVisible();
    await openMenu(admin, "프로그램 관리");
    await search(admin, run, 3);
    await button(admin, `${run} 앱 삭제`).click();
    await button(admin, "프로그램 삭제").click();
    await expect(admin.getByText(`${run} 앱 프로그램을 삭제했습니다.`)).toBeVisible();
    await expect(admin.getByText("프로그램 2개", { exact: true })).toBeVisible();
    await expectFits(admin);
  });

  await test.step("M-3: 분류를 지우면 프로그램은 분류 없음이 된다", async () => {
    await openMenu(admin, "분류 관리");
    await button(admin, `${category} 삭제`).click();
    await button(admin, "분류 삭제").click();
    await expect(admin.getByText(`${category} 분류를 삭제했습니다.`)).toBeVisible();
    await visitor.reload();
    await expect(visitor.getByRole("definition").filter({ hasText: "분류 없음" })).toBeVisible();
  });

  await test.step("P-2, P-7, U-2: 남은 프로그램을 지우고 로그아웃한다", async () => {
    await openMenu(page, "프로그램");
    await openMenu(page, "내 프로그램");
    await search(page, run, 2);
    for (const title of [name, `${run} 웹`]) {
      await link(page, title).click();
      await expect(heading(page, title)).toBeFocused();
      await button(page, "삭제").click();
      await button(page, "프로그램 삭제").click();
      await expect(page.getByText(`${title} 프로그램을 삭제했습니다.`)).toBeVisible();
    }
    const me = (await (await page.request.get("/api/me")).json()) as {
      storage: { used_bytes: number };
    };
    expect(me.storage.used_bytes).toBe(0);
    await visitor.reload();
    await expect(heading(visitor, "페이지를 찾을 수 없습니다")).toBeVisible();
    await button(page, "로그아웃").click();
    await expect(page.getByText("로그아웃했습니다.")).toBeVisible();
    await expect(page).toHaveURL("/");
    await page.goto("/my/programs");
    await expect(heading(page, "로그인")).toBeVisible();
  });

  expect(problems).toEqual([]);
});
