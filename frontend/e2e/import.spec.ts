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

async function setModelDock(baseUrl: string | null) {
  const response = await admin.put("/api/admin/integrations", {
    data: {
      modeldock: {
        base_url: baseUrl,
        model: baseUrl && "e2e-model",
        timeout_seconds: 120,
        max_input_chars: 24_000,
      },
    },
  });
  expect(response.ok()).toBe(true);
}

test.beforeEach(async ({ playwright, baseURL }) => {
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
  // 회원의 쿠키를 물려받으면 관리자로 로그인할 때 회원의 로그인이 끝난다.
  admin = await playwright.request.newContext({
    baseURL,
    extraHTTPHeaders,
    storageState: { cookies: [], origins: [] },
  });
  const login = await admin.post("/api/auth/login", { data: { email: adminEmail, password } });
  expect(login.ok()).toBe(true);
  await setModelDock(`http://127.0.0.1:${(fake.address() as AddressInfo).port}`);
});

test.afterEach(async () => {
  release();
  await setModelDock(null);
  await admin.dispose();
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
  await expect(live(page)).toHaveText(
    "비공개 저장소는 아직 자동 정리할 수 없습니다. 직접 입력해 등록해 주세요.",
  );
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
