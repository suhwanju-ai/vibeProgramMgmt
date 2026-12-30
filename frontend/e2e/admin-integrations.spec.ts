import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { type BrowserContext, expect, type Page, test } from "@playwright/test";

const password = process.env.E2E_PASSWORD!;
const adminEmail = process.env.E2E_ADMIN_EMAIL!;
const extraHTTPHeaders = { Origin: process.env.E2E_ORIGIN! };
const API = "/api/admin/integrations";
const KEY = "e2e-modeldock-key-91c2";
const defaults = { import_daily_limit: 20, storage_user_quota_bytes: 2 * 1024 ** 3 };

let admin: BrowserContext;
let fake: Server;
let fakeUrl: string;
/** 가짜 ModelDock이 받은 `Authorization` */
let received: (string | undefined)[];

const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function resetSettings() {
  const response = await admin.request.put(API, {
    data: {
      modeldock: {
        base_url: null,
        model: null,
        timeout_seconds: 120,
        max_input_chars: 24_000,
        api_key: null,
      },
      limits: defaults,
    },
  });
  expect(response.ok()).toBe(true);
}

test.beforeEach(async ({ browser }, testInfo) => {
  received = [];
  fake = createServer((request, response) => {
    received.push(request.headers.authorization);
    request.resume();
    const allowed = request.headers.authorization === `Bearer ${KEY}`;
    response.writeHead(allowed ? 200 : 401, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify(
        allowed
          ? {
              id: "e2e",
              object: "chat.completion",
              choices: [
                { index: 0, finish_reason: "stop", message: { role: "assistant", content: "OK" } },
              ],
            }
          : { error: { message: "no" } },
      ),
    );
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;

  const { baseURL, viewport } = testInfo.project.use;
  admin = await browser.newContext({
    baseURL,
    viewport,
    extraHTTPHeaders,
    storageState: { cookies: [], origins: [] },
  });
  const login = await admin.request.post("/api/auth/login", {
    data: { email: adminEmail, password },
  });
  expect(login.ok()).toBe(true);
  await resetSettings();
});

// 파일 시험은 용량이 기본값이라고 보므로 실패해도 되돌린다.
test.afterEach(async () => {
  await resetSettings();
  await admin.close();
  await new Promise((resolve) => fake.close(resolve));
});

/** 이슈 #15 완료 조건 */
test("ModelDock을 시험하고 저장하며, 다른 주소에는 키를 다시 받는다", async ({}, testInfo) => {
  test.slow();
  const page = await admin.newPage();
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) problems.push(message.text());
  });
  const address = page.getByLabel("ModelDock 주소");
  const key = page.getByRole("textbox", { name: "새 API 키" });
  const panel = page.getByRole("region", { name: "ModelDock 연결" });

  await test.step("메뉴로 연다", async () => {
    await page.goto("/");
    const menu = page.getByRole("navigation", { name: "주 메뉴" });
    if (testInfo.project.name === "360px") {
      const toggle = menu.getByRole("button", { name: "관리" });
      await toggle.focus();
      await page.keyboard.press("Enter");
      await expect(menu.getByRole("link", { name: "회원 관리" })).toBeInViewport({ ratio: 1 });
      await expectNoHorizontalScroll(page);
      await page.keyboard.press("Tab");
      await expect(menu.getByRole("link", { name: "회원 관리" })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(toggle).toBeFocused();
      await expect(menu.getByRole("link", { name: "분류 관리" })).toBeHidden();
      await toggle.click();
      await heading(page, "프로그램").click();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await toggle.click();
    }
    await menu.getByRole("link", { name: "연동과 한도" }).click();
    await expect(heading(page, "연동과 한도 설정")).toBeFocused();
    await expect(page.getByText(/^아직 설정되지 않았습니다/)).toBeVisible();
    await expectNoHorizontalScroll(page);
  });

  await test.step("저장하지 않은 값으로 시험한다", async () => {
    await button(page, "연결 시험").click();
    await expect(address).toBeFocused();
    await expect(page.getByText("오류: ModelDock 주소를 입력해 주세요.")).toBeVisible();

    await address.fill(fakeUrl);
    await page.getByLabel("모델 이름").fill("e2e-model");
    await button(page, "연결 시험").click();
    await expect(panel.getByText(/^오류: ModelDock이 API 키를 받아 주지 않았습니다/)).toBeVisible();

    await page.getByRole("radio", { name: "새 키 입력" }).check();
    await expect(panel.getByText(/받아 주지 않았습니다/)).toHaveCount(0);
    await key.fill(KEY);
    await button(page, "연결 시험").click();
    await expect(
      panel.getByText(/^연결되었습니다\. 응답 시간 [\d.]+초\. 아직 저장하지 않았습니다\.$/),
    ).toBeVisible();
    expect(received).toEqual([undefined, `Bearer ${KEY}`]);
    await expectNoHorizontalScroll(page);
    const stored = (await (await admin.request.get(API)).json()) as { modeldock: object };
    expect(stored.modeldock).toMatchObject({ base_url: null, api_key: { registered: false } });
  });

  await test.step("링크 로컬 주소는 저장하지 않는다", async () => {
    await address.fill("http://169.254.169.254");
    await button(page, "ModelDock 연결 저장").click();
    await expect(
      page.getByText("오류: http:// 또는 https://로 시작하는 ModelDock 서버 주소를 입력해 주세요."),
    ).toBeVisible();
    await expect(address).toBeFocused();
    await expect(key).toHaveValue(KEY);
  });

  await test.step("저장하고 새로 열어도 저장된 키로 시험한다", async () => {
    await address.fill(`${fakeUrl}/v1/`);
    await page.getByLabel("제한 시간(초)").fill("90");
    await page.getByLabel("입력 길이 상한(글자)").fill("17,000");
    await key.press("Enter");
    await expect(panel.getByText("저장했습니다.")).toBeVisible();
    await expect(address).toHaveValue(fakeUrl);
    await expect(key).toHaveCount(0);

    await page.reload();
    await expect(page.getByText(/^설정되어 있습니다/)).toBeVisible();
    await expect(page.getByText(/^등록됨 · 끝 4자리 91c2 · /)).toBeVisible();
    await expect(page.getByLabel("제한 시간(초)")).toHaveValue("90");
    await expect(page.getByLabel("입력 길이 상한(글자)")).toHaveValue("17000");
    await button(page, "연결 시험").click();
    await expect(panel.getByText(/^연결되었습니다\. 응답 시간 [\d.]+초\.$/)).toBeVisible();
    expect(received.at(-1)).toBe(`Bearer ${KEY}`);
    expect(await page.content()).not.toContain(KEY);
  });

  await test.step("다른 주소를 시험하거나 저장하려면 키를 다시 넣어야 한다", async () => {
    const count = received.length;
    await address.focus();
    await page.keyboard.press("End");
    await page.keyboard.type("/other");
    await expect(page.getByRole("radio", { name: "저장된 키 사용" })).toBeDisabled();
    await expect(page.getByText("주소를 바꾸려면 API 키를 다시 입력해 주세요.")).toBeVisible();
    await expect(address).toBeFocused();
    for (const action of ["연결 시험", "ModelDock 연결 저장"]) {
      await button(page, action).click();
      await expect(page.getByText("오류: API 키를 입력해 주세요.")).toBeVisible();
      await expect(key).toBeFocused();
    }
    expect(received).toHaveLength(count);
    await expectNoHorizontalScroll(page);

    // 화면을 거치지 않아도 서버가 막는다.
    const refused = await admin.request.post(`${API}/modeldock/test`, {
      data: { base_url: `${fakeUrl}/other`, model: "e2e-model" },
    });
    expect(refused.status()).toBe(422);
    expect(received).toHaveLength(count);

    await address.fill(fakeUrl);
    await expect(page.getByRole("radio", { name: "저장된 키 사용" })).toBeChecked();
  });

  await test.step("주소를 비우면 물은 뒤 연결과 키를 지운다", async () => {
    await address.fill("");
    await expect(
      page.getByText("저장하면 ModelDock 연결이 해제되고 등록된 키도 지워집니다."),
    ).toBeVisible();
    await button(page, "ModelDock 연결 저장").click();
    await expect(button(page, "취소")).toBeFocused();
    await expectNoHorizontalScroll(page);
    await button(page, "지우고 저장").click();
    await expect(panel.getByText("저장했습니다.")).toBeVisible();
    await expect(page.getByText(/^아직 설정되지 않았습니다/)).toBeVisible();
    await expect(page.getByRole("radio", { name: "키 없이 연결" })).toBeChecked();
  });

  expect(problems).toEqual([]);
});

test("사용 한도를 바꾸면 회원의 용량에 바로 적용된다", async ({ page: memberPage }, testInfo) => {
  const page = await admin.newPage();
  await page.goto("/admin/integrations");
  const count = page.getByLabel("하루 자동 정리 횟수");
  const quota = page.getByLabel("회원별 파일 용량");
  const unit = page.getByRole("combobox", { name: "용량 단위" });
  await expect(count).toHaveValue("20");
  await expect(quota).toHaveValue("2");
  await expect(unit).toHaveValue("GB");

  // 숫자와 단위는 한 줄에 있다.
  const [amountBox, unitBox] = [await quota.boundingBox(), await unit.boundingBox()];
  expect(Math.abs(amountBox!.y - unitBox!.y)).toBeLessThan(2);
  const saveBox = await button(page, "사용 한도 저장").boundingBox();
  if (testInfo.project.name === "360px") expect(saveBox!.width).toBeGreaterThan(280);

  await quota.fill("99");
  await unit.selectOption("MB");
  await button(page, "사용 한도 저장").click();
  await expect(page.getByText("오류: 100MB부터 1TB까지 입력할 수 있습니다.")).toBeVisible();
  await expect(quota).toBeFocused();

  await count.fill("5");
  await quota.fill("3");
  await unit.selectOption("GB");
  await button(page, "사용 한도 저장").click();
  await expect(page.getByText("저장했습니다.")).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.reload();
  await expect(count).toHaveValue("5");
  await expect(quota).toHaveValue("3");
  const me = (await (await memberPage.request.get("/api/me")).json()) as {
    storage: { quota_bytes: number };
  };
  expect(me.storage.quota_bytes).toBe(3 * 1024 ** 3);

  // 저장하지 않은 내용이 있으면 옮기기 전에 묻는다.
  await count.fill("6");
  const menu = page.getByRole("navigation", { name: "주 메뉴" });
  const admins = menu.getByRole("button", { name: "관리" });
  if (testInfo.project.name === "360px") await admins.click();
  await menu.getByRole("link", { name: "분류 관리" }).click();
  await expect(button(page, "계속 작성")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(count).toHaveValue("6");
  if (testInfo.project.name === "360px") {
    await expect(admins).toBeFocused();
    await admins.click();
  }
  await menu.getByRole("link", { name: "분류 관리" }).click();
  await button(page, "나가기").click();
  await expect(heading(page, "분류 관리")).toBeFocused();
});

test("회원은 403 화면이고 API도 거절한다", async ({ page }) => {
  await page.goto("/admin/integrations");
  await expect(heading(page, "이 페이지를 볼 권한이 없습니다")).toBeVisible();
  await expect(page.getByRole("button", { name: "관리", exact: true })).toHaveCount(0);
  expect((await page.request.get(API)).status()).toBe(403);
});
