import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

const password = process.env.E2E_PASSWORD!;
const adminEmail = process.env.E2E_ADMIN_EMAIL!;
const extraHTTPHeaders = { Origin: process.env.E2E_ORIGIN! };

const answer = {
  summary: "사진을 날짜별로 정리하는 도구",
  description:
    "## 소개\n<script>window.hacked = 1</script><img src=x onerror=\"window.hacked = 1\">\n[링크](javascript:window.hacked=1)\n\n- 사진을 옮깁니다.",
  features: ["날짜별 폴더 만들기"],
  tech_stack: ["Python"],
  install_guide: "압축을 풀고 실행합니다.",
  tags: ["사진"],
  program_type: "local",
};

const ASK = "동의가 필요합니다. 비공개 저장소의 내용을 보내기 전에 확인해 주세요.";

let admin: APIRequestContext;
let fake: Server;
/** 가짜 ModelDock이 받은 요청 수 */
let received: number;
/** 가짜 ModelDock이 답하게 한다. 그 전에는 정리하는 중에 머문다. */
let release: () => void;

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const github = (page: Page) => page.getByLabel("GitHub 주소");
const panel = (page: Page) => page.getByRole("region", { name: "GitHub로 초안 만들기" });
const live = (page: Page) => panel(page).getByRole("status");
const repo = (name: string) => `https://github.com/example/${name}-${Date.now()}`;

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/** 시험을 거듭해도 하루 횟수를 다 쓰지 않는 한도 */
const ENOUGH = 1000;

async function setModelDock(baseUrl: string | null, dailyLimit = ENOUGH) {
  const response = await admin.put("/api/admin/integrations", {
    data: {
      modeldock: {
        base_url: baseUrl,
        model: baseUrl && "e2e-model",
        timeout_seconds: 120,
        max_input_chars: 24_000,
      },
      limits: { import_daily_limit: dailyLimit, storage_user_quota_bytes: 2 * 1024 ** 3 },
    },
  });
  expect(response.ok()).toBe(true);
}

// 로그인은 IP마다 횟수 제한이 있어 시험마다 하지 않고 파일마다 한 번만 한다.
test.beforeAll(async ({ playwright }) => {
  // 회원의 쿠키를 물려받으면 관리자로 로그인할 때 회원의 로그인이 끝난다.
  admin = await playwright.request.newContext({
    baseURL: process.env.E2E_ORIGIN!,
    extraHTTPHeaders,
    storageState: { cookies: [], origins: [] },
  });
  const login = await admin.post("/api/auth/login", { data: { email: adminEmail, password } });
  expect(login.ok()).toBe(true);
});

test.afterAll(() => admin.dispose());

test.beforeEach(async () => {
  received = 0;
  const released = new Promise<void>((resolve) => (release = resolve));
  fake = createServer((request, response) => {
    received += 1;
    request.resume();
    void released.then(() => {
      response.writeHead(200, { "Content-Type": "application/json" });
      const message = { role: "assistant", content: JSON.stringify(answer) };
      response.end(JSON.stringify({ choices: [{ index: 0, finish_reason: "stop", message }] }));
    });
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  await setModelDock(`http://127.0.0.1:${(fake.address() as AddressInfo).port}`);
});

test.afterEach(async () => {
  release();
  await setModelDock(null, 20);
  await new Promise((resolve) => fake.close(resolve));
});

/** 이슈 #18 완료 조건 */
test("저장소를 읽어 빈 항목만 채우고, 새로고침해도 이어서 본다", async ({ page }) => {
  test.slow();
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) problems.push(message.text());
  });
  const url = repo("tool");
  await page.goto("/programs/new");
  await github(page).fill(`${url}/tree/main`);
  await github(page).press("Enter");
  await expect(live(page)).toHaveText("정리하는 중");
  await expect(panel(page).getByText("2 정리하기 (진행 중)")).toHaveAttribute(
    "aria-current",
    "step",
  );
  await expect(button(page, "자동 정리 중…")).toHaveAttribute("aria-disabled", "true");
  await expect(page).toHaveURL(/\/programs\/new\?import=[0-9a-f-]+$/);
  await expectNoHorizontalScroll(page);

  await page.reload();
  await expect(live(page)).toHaveText("정리하는 중");
  await expect(github(page)).toHaveValue(url);
  expect(received).toBe(1);

  // 아래쪽을 입력하는 동안 결과가 와도 초점, 입력, 화면 위치가 그대로다.
  await page.getByLabel("이름").fill("내가 쓴 이름");
  const version = page.getByLabel("버전");
  await version.click();
  await page.keyboard.type("9.9");
  await expect(page.getByText("자동 정리: 정리하는 중")).toBeVisible();
  const before = (await version.boundingBox())!.y;
  release();
  await expect(live(page)).toHaveText("초안을 채웠습니다. 내용을 확인한 뒤 등록해 주세요.");
  await expect(page.getByLabel("한 줄 소개")).toHaveValue(answer.summary);
  await expect(version).toBeFocused();
  await expect(version).toHaveValue("9.9");
  await expect.poll(async () => Math.abs((await version.boundingBox())!.y - before)).toBeLessThan(2);
  await expect(page.getByLabel("이름")).toHaveValue("내가 쓴 이름");
  await expect(page.getByLabel("한 줄 소개")).toHaveAccessibleDescription(/^자동 작성/);
  await expectNoHorizontalScroll(page);

  await page.getByRole("link", { name: "자동 정리 보기" }).click();
  await expect(page.getByRole("heading", { name: "GitHub로 초안 만들기" })).toBeFocused();
  await expect(panel(page).getByText("이미 입력해 그대로 둔 항목: 이름, 버전")).toBeVisible();

  await button(page, "상세 소개 미리보기").click();
  const preview = page.getByRole("region", { name: "상세 소개 미리보기 결과" });
  await expect(preview.getByText("사진을 옮깁니다.")).toBeVisible();
  await expect(preview.locator("script, img, a[href^='javascript']")).toHaveCount(0);

  // 저장하기 전에는 프로그램이 없다.
  const mine = async () =>
    ((await (await page.request.get("/api/me/programs?size=100")).json()) as {
      items: { name: string }[];
    }).items.filter(({ name }) => name === "내가 쓴 이름").length;
  const count = await mine();

  await page.getByLabel("한 줄 소개").fill("고친 소개");
  await expect(page.getByLabel("한 줄 소개")).not.toHaveAccessibleDescription(/자동 작성/);
  await page.getByLabel("상태").selectOption({ label: "운영 중" });
  await button(page, "프로그램 등록").click();
  await expect(page.getByRole("heading", { level: 1, name: "내가 쓴 이름" })).toBeVisible();
  await expect(page.getByText("고친 소개")).toBeVisible();
  await expect(page.getByText("압축을 풀고 실행합니다.")).toBeVisible();
  expect(await mine()).toBe(count + 1);
  expect(await page.evaluate(() => "hacked" in window)).toBe(false);
  expect(problems).toEqual([]);
});

test("실패와 비공개는 까닭을 알리고 다시 시도할 수 있다", async ({ page }) => {
  test.slow();
  await page.goto("/programs/new");
  await page.getByLabel("이름").fill("직접 쓴 이름");
  await github(page).fill("https://gitlab.com/a/b");
  await button(page, "자동 정리").click();
  await expect(github(page)).toBeFocused();
  await expect(panel(page).getByText(/^오류:/)).toBeVisible();

  await github(page).fill(repo("missing"));
  await button(page, "자동 정리").click();
  await expect(live(page)).toHaveText(
    "자동 정리를 하지 못했습니다. 저장소가 없거나 볼 권한이 없습니다.",
  );
  await expect(page.getByRole("heading", { name: "GitHub로 초안 만들기" })).toBeFocused();
  await expect(panel(page).getByRole("link", { name: "토큰 등록하기(새 탭)" })).toBeVisible();
  await expectNoHorizontalScroll(page);
  const failed = page.url();

  await button(page, "다시 시도").click();
  await expect(page).not.toHaveURL(failed);
  await expect(live(page)).toHaveText(/^자동 정리를 하지 못했습니다/);

  await github(page).fill(repo("private"));
  await button(page, "자동 정리").click();
  await expect(live(page)).toHaveText(ASK);
  await expectNoHorizontalScroll(page);
  expect(received).toBe(0);
  await expect(page.getByLabel("이름")).toHaveValue("직접 쓴 이름");
});

test("기다리지 않기로 한 결과는 채우지 않고, 다른 저장소는 끝난 뒤에 시작한다", async ({
  page,
}) => {
  test.slow();
  const first = repo("first");
  await page.goto("/programs/new");
  await github(page).fill(first);
  await button(page, "자동 정리").click();
  await expect(live(page)).toHaveText("정리하는 중");
  await button(page, "결과를 기다리지 않기").click();
  await expect(github(page)).toBeFocused();
  await expect(page).toHaveURL(/\/programs\/new$/);

  await github(page).fill(repo("second"));
  await button(page, "자동 정리").click();
  await expect(live(page)).toContainText(`앞서 시작한 ${first} 정리가 아직 끝나지 않았습니다.`);
  await expectNoHorizontalScroll(page);
  release();
  await expect(live(page)).toHaveText("앞선 정리가 끝났습니다. '자동 정리'를 다시 눌러 주세요.");
  await expect(page.getByLabel("이름")).toHaveValue("");

  await setModelDock(null);
  await button(page, "자동 정리").click();
  await expect(live(page)).toContainText("GitHub 기본 정보만 채웠습니다.");
  await expect(page.getByLabel("한 줄 소개")).toHaveValue("Photo organizer");
  await expect(button(page, "다시 시도")).toBeVisible();
  await expectNoHorizontalScroll(page);
});

/** 이슈 #20 완료 조건 */
test("비공개 저장소는 동의한 뒤에만 보내고, 그 내용을 공개할 때마다 확인받는다", async ({
  page,
}) => {
  test.slow();
  const url = repo("private");
  await page.goto("/programs/new");
  await github(page).fill(url);
  await button(page, "자동 정리").click();
  await expect(live(page)).toHaveText(ASK);
  await expect(panel(page).getByText(url)).toBeVisible();
  await expect(
    panel(page).getByText("동의하기 전에는 이 저장소의 내용을 더 읽거나 보내지 않습니다."),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);

  // 새로고침해도 다시 묻고, 묻는 동안에는 보내지 않는다.
  await page.reload();
  await expect(live(page)).toHaveText(ASK);
  expect(received).toBe(0);

  await button(page, "동의하고 정리하기").click();
  await expect(live(page)).toHaveText("정리하는 중");
  await expect(page.getByRole("heading", { name: "GitHub로 초안 만들기" })).toBeFocused();
  release();
  await expect(live(page)).toHaveText("초안을 채웠습니다. 내용을 확인한 뒤 등록해 주세요.");
  expect(received).toBe(1);

  const name = `비공개 내용 ${Date.now()}`;
  await page.getByLabel("이름").fill(name);
  await page.getByLabel("상태").selectOption({ label: "운영 중" });
  const visibility = page.getByRole("radiogroup", { name: "공개 범위" });
  await expect(visibility).toHaveAccessibleDescription(
    /비공개 저장소에서 정리한 내용이 들어 있습니다/,
  );
  await page.getByRole("radio", { name: "회원 공개" }).check();
  await button(page, "프로그램 등록").click();
  const dialog = page.getByRole("dialog", { name: "비공개 저장소의 내용을 공개할까요?" });
  await expect(dialog).toContainText("등록하면 로그인한 회원이 저장소 주소와 정리한 내용을");
  await expect(dialog.getByRole("button", { name: "취소" })).toBeFocused();
  await expectNoHorizontalScroll(page);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("radio", { name: "회원 공개" })).toBeFocused();

  await button(page, "프로그램 등록").click();
  await dialog.getByRole("button", { name: "확인하고 등록" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();

  // 저장한 뒤에도 더 넓힐 때는 다시 묻고, 다른 수정에서는 묻지 않는다.
  const detail = page.url();
  await page.goto(`${detail}/edit`);
  await page.getByLabel("한 줄 소개").fill("고친 소개");
  await button(page, "저장").click();
  await expect(page.getByText("저장했습니다.")).toBeVisible();
  await page.goto(`${detail}/edit`);
  await page.getByRole("radio", { name: "전체 공개" }).check();
  await button(page, "저장").click();
  await expect(dialog).toContainText("저장하면 로그인하지 않은 사람도");
  await dialog.getByRole("button", { name: "확인하고 저장" }).click();
  await expect(page.getByText("저장했습니다.")).toBeVisible();
  await expect(page).toHaveURL(detail);
});

test("동의하지 않으면 보내지 않고 직접 입력해 확인 없이 등록한다", async ({ page }) => {
  await page.goto("/programs/new");
  await github(page).fill(repo("private"));
  await button(page, "자동 정리").click();
  await expect(live(page)).toHaveText(ASK);
  await button(page, "동의하지 않고 직접 입력").click();
  await expect(live(page)).toHaveText("자료를 보내지 않았습니다. 직접 입력해 등록해 주세요.");
  await expect(page.getByRole("radio", { name: "웹사이트" })).toBeFocused();
  await expect(page).toHaveURL(/\/programs\/new$/);
  expect(received).toBe(0);

  const name = `직접 입력 ${Date.now()}`;
  await page.getByRole("radio", { name: "로컬 프로그램" }).check();
  await page.getByLabel("이름").fill(name);
  await page.getByLabel("한 줄 소개").fill("직접 쓴 소개");
  await page.getByLabel("상태").selectOption({ label: "운영 중" });
  await page.getByRole("radio", { name: "회원 공개" }).check();
  await button(page, "프로그램 등록").click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  expect(received).toBe(0);
});

/** 이슈 #19 완료 조건 */
test("하루 횟수를 다 쓰면 작업을 만들지 않고, 채운 초안으로 직접 등록할 수 있다", async ({
  page,
}) => {
  test.slow();
  const me = (await (await page.request.get("/api/me")).json()) as {
    imports: { remaining_today: number; daily_limit: number };
  };
  const limit = me.imports.daily_limit - me.imports.remaining_today + 1;
  await setModelDock(null, limit);

  await page.goto("/programs/new");
  await expect(panel(page).getByText(`오늘 ${limit}회 중 1회 남음`)).toBeVisible();
  await github(page).fill(repo("limit"));
  await button(page, "자동 정리").click();
  await expect(live(page)).toHaveText(
    "자동 정리 서버가 아직 설정되지 않아 GitHub 기본 정보만 채웠습니다. 나머지는 직접 입력해 주세요.",
  );
  await expect(panel(page).getByText(`오늘 ${limit}회 중 0회 남음`)).toBeVisible();
  await expect(
    panel(page).getByText("오늘 남은 횟수가 없습니다. 직접 입력해 등록할 수 있습니다."),
  ).toBeVisible();
  await expect(page.getByText("오늘 횟수를 1회 더 씁니다.")).toHaveCount(0);
  await expectNoHorizontalScroll(page);

  const refused = page.waitForResponse(
    (response) => response.url().endsWith("/api/imports") && response.status() === 429,
  );
  const filled = page.url();
  await button(page, "다시 시도").click();
  await refused;
  await expect(live(page)).toHaveText(
    "오늘 남은 자동 정리 횟수가 0회입니다. 내일 다시 하거나 직접 입력해 등록해 주세요.",
  );
  await expect(button(page, "다시 시도")).toHaveCount(0);
  await expect(page).toHaveURL(filled);
  await expectNoHorizontalScroll(page);

  await expect(page.getByLabel("한 줄 소개")).toHaveValue("Photo organizer");
  const name = `한도 시험 ${Date.now()}`;
  await page.getByLabel("이름").fill(name);
  await page.getByRole("radio", { name: "로컬 프로그램" }).check();
  await page.getByLabel("상태").selectOption({ label: "운영 중" });
  await button(page, "프로그램 등록").click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
});

test("한도가 0이면 회원에게 버튼이 없고, 관리자는 횟수 없이 쓸 수 있다", async ({
  page,
  browser,
  baseURL,
}) => {
  await setModelDock(null, 0);
  await page.goto("/programs/new");
  await expect(
    panel(page).getByText("지금은 자동 정리를 사용할 수 없습니다. 직접 입력해 등록해 주세요."),
  ).toBeVisible();
  await expect(button(page, "자동 정리")).toHaveCount(0);

  const context = await browser.newContext({ baseURL, storageState: await admin.storageState() });
  const adminPage = await context.newPage();
  await adminPage.goto("/programs/new");
  await github(adminPage).fill(repo("admin"));
  await expect(panel(adminPage).getByText(/회 남음/)).toHaveCount(0);
  await button(adminPage, "자동 정리").click();
  await expect(live(adminPage)).toContainText("GitHub 기본 정보만 채웠습니다.");
  await expect(button(adminPage, "다시 시도")).toBeVisible();
  await expect(panel(adminPage).getByText(/회 남음|1회 더 씁니다/)).toHaveCount(0);
  await expect(
    adminPage.getByRole("link", { name: "연동과 한도 설정 열기(새 탭)" }),
  ).toBeVisible();
  await context.close();
});

test("화면을 연 뒤 한도가 바뀌어도 두 숫자가 맞고, 0이 되면 초점을 제목으로 옮긴다", async ({
  page,
}) => {
  await page.goto("/programs/new");
  await expect(panel(page).getByText(/^오늘 1000회 중/)).toBeVisible();
  await setModelDock(null, 500);
  await github(page).fill(repo("changed"));
  await button(page, "자동 정리").click();
  await expect(live(page)).toContainText("GitHub 기본 정보만 채웠습니다.");
  const me = (await (await page.request.get("/api/me")).json()) as {
    imports: { remaining_today: number };
  };
  await expect(
    panel(page).getByText(`오늘 500회 중 ${me.imports.remaining_today}회 남음`),
  ).toBeVisible();

  await button(page, "자동 정리").focus();
  await setModelDock(null, 0);
  // 다른 창에서 돌아온 것과 같다.
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(button(page, "자동 정리")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "GitHub로 초안 만들기" })).toBeFocused();
});
