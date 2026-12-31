import { type BrowserContext, expect, type Page, test } from "@playwright/test";

const password = process.env.E2E_PASSWORD!;
const adminEmail = process.env.E2E_ADMIN_EMAIL!;
const extraHTTPHeaders = { Origin: process.env.E2E_ORIGIN! };
const PREFIX = "관리시험";

let admin: BrowserContext;

const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test.beforeEach(async ({ browser }, testInfo) => {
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
});

// 목록 시험은 분류가 처음 두 개뿐이라고 보므로, 실패해도 만든 것을 지운다.
test.afterEach(async () => {
  const response = await admin.request.get("/api/categories");
  const { items } = (await response.json()) as { items: { id: string; name: string }[] };
  for (const { id, name } of items) {
    if (name.startsWith(PREFIX)) await admin.request.delete(`/api/admin/categories/${id}`);
  }
  await admin.close();
});

/** 이슈 #14 완료 조건: 추가, 수정, 삭제하고, 삭제한 분류의 프로그램은 '분류 없음'이 된다. */
test("분류를 추가하고 고치고 지우면 프로그램이 분류 없음이 된다", async ({
  page: memberPage,
}, testInfo) => {
  test.slow();
  const problems: string[] = [];
  const watch = (page: Page) => {
    page.on("pageerror", (error) => problems.push(error.message));
    page.on("console", (message) => {
      if (message.text().includes("Content Security Policy")) problems.push(message.text());
    });
  };
  const page = await admin.newPage();
  watch(page);
  watch(memberPage);
  const run = `${PREFIX}${testInfo.project.name}${Date.now()}`;
  const first = `${run}가`;
  // 띄어쓰기가 없는 50자
  const long = `${run}${"W".repeat(50 - [...run].length)}`;
  const names = () =>
    page
      .getByRole("row")
      .filter({ hasText: PREFIX })
      .getByRole("cell")
      .filter({ hasText: PREFIX })
      .filter({ hasNot: page.getByRole("button") });
  let programUrl = "";

  await test.step("메뉴로 열고 키보드로 추가한다", async () => {
    await page.goto("/");
    const menu = page.getByRole("navigation", { name: "주 메뉴" });
    if (testInfo.project.name === "360px") {
      await expect(menu.getByRole("link")).toHaveCount(4);
      await menu.getByRole("button", { name: "관리" }).click();
    }
    // 즐겨찾기는 사이드바에만 있다.
    await expect(menu.getByRole("link")).toHaveCount(testInfo.project.name === "360px" ? 8 : 9);
    await expectNoHorizontalScroll(page);
    await menu.getByRole("link", { name: "분류 관리" }).click();
    await expect(heading(page, "분류 관리")).toBeFocused();

    const name = page.getByLabel("분류 이름");
    await name.focus();
    await page.keyboard.type(first);
    await page.keyboard.press("Enter");
    await expect(page.getByText(`${first} 분류를 추가했습니다.`)).toBeVisible();
    await expect(name).toBeFocused();
    await expect(name).toHaveValue("");
    await page.keyboard.type(long);
    await page.keyboard.press("Tab");
    await page.keyboard.type("9000");
    await page.keyboard.press("Enter");
    await expect(page.getByText(`${long} 분류를 추가했습니다.`)).toBeVisible();
    // 비워 둔 순서는 그때의 맨 뒤(21)다.
    await expect(names()).toHaveText([first, long]);
    await expectNoHorizontalScroll(page);
  });

  await test.step("이름이 겹치면 입력란에 알린다", async () => {
    await page.getByLabel("분류 이름").fill(first);
    await button(page, "추가").click();
    await expect(page.getByText("오류: 이미 있는 분류입니다.")).toBeVisible();
    await expect(page.getByLabel("분류 이름")).toBeFocused();
    await page.getByLabel("분류 이름").fill("");
  });

  await test.step("회원이 등록 양식에서 분류를 고른다", async () => {
    await memberPage.goto("/programs/new");
    await memberPage.getByRole("radio", { name: "앱" }).check();
    await memberPage.getByLabel("이름").fill(`${run} 프로그램`);
    await memberPage.getByLabel("한 줄 소개").fill("분류 시험");
    await memberPage.getByLabel("상태").selectOption({ label: "운영 중" });
    await memberPage.getByLabel("분류", { exact: true }).selectOption({ label: long });
    await expectNoHorizontalScroll(memberPage);
    await memberPage.getByRole("button", { name: "프로그램 등록" }).click();
    await expect(heading(memberPage, `${run} 프로그램`)).toBeFocused();
    programUrl = memberPage.url();
    await expect(memberPage.getByRole("definition").filter({ hasText: long })).toBeVisible();
  });

  await test.step("이름과 순서를 고치면 자리가 바뀌고 그 행의 버튼으로 돌아온다", async () => {
    await button(page, `${long} 수정`).click();
    const form = page.getByRole("form", { name: `${long} 수정` });
    await expect(form.getByLabel("분류 이름")).toBeFocused();
    await expectNoHorizontalScroll(page);
    await page.keyboard.press("Escape");
    await expect(button(page, `${long} 수정`)).toBeFocused();

    await page.keyboard.press("Enter");
    await form.getByLabel("분류 이름").fill(`${run}나`);
    await form.getByLabel("순서").fill("0");
    await page.keyboard.press("Enter");
    await expect(page.getByText(`${run}나 분류를 저장했습니다.`)).toBeVisible();
    await expect(names()).toHaveText([`${run}나`, first]);
    await expect(button(page, `${run}나 수정`)).toBeFocused();

    await memberPage.reload();
    await expect(
      memberPage.getByRole("definition").filter({ hasText: `${run}나` }),
    ).toBeVisible();
  });

  await test.step("고치던 내용이 있으면 다른 행으로 옮기기 전에 묻는다", async () => {
    await button(page, `${run}나 수정`).click();
    await page.getByRole("form").getByLabel("분류 이름").fill("버릴 이름");
    await button(page, `${first} 수정`).click();
    await expect(button(page, "계속 작성")).toBeFocused();
    await button(page, "나가기").click();
    const form = page.getByRole("form", { name: `${first} 수정` });
    await expect(form.getByLabel("분류 이름")).toBeFocused();
    await form.getByRole("button", { name: "취소" }).click();
    await expect(names()).toHaveText([`${run}나`, first]);
  });

  await test.step("회원의 비공개 프로그램까지 세고, 지우면 분류 없음이 된다", async () => {
    await button(page, `${run}나 삭제`).click();
    await expect(button(page, "취소")).toBeFocused();
    await expect(page.getByText("이 분류의 프로그램 1개는 '분류 없음'이 됩니다.")).toBeVisible();
    await expectNoHorizontalScroll(page);
    await page.keyboard.press("Escape");
    await expect(button(page, `${run}나 삭제`)).toBeFocused();
    await page.keyboard.press("Enter");
    await button(page, "분류 삭제").click();
    await expect(page.getByText(`${run}나 분류를 삭제했습니다.`)).toBeVisible();
    await expect(page.getByRole("heading", { name: "분류 목록" })).toBeFocused();
    await expect(names()).toHaveText([first]);

    await memberPage.goto(programUrl);
    await expect(heading(memberPage, `${run} 프로그램`)).toBeVisible();
    await expect(
      memberPage.getByRole("definition").filter({ hasText: "분류 없음" }),
    ).toBeVisible();
  });

  await test.step("고르는 사이에 지워진 분류는 다시 고르게 한다", async () => {
    await memberPage.goto(`${programUrl}/edit`);
    const category = memberPage.getByLabel("분류", { exact: true });
    await expect(category).toHaveValue("");
    await category.selectOption({ label: first });
    await button(page, `${first} 삭제`).click();
    await button(page, "분류 삭제").click();
    await expect(page.getByText(`${first} 분류를 삭제했습니다.`)).toBeVisible();

    await button(memberPage, "저장").click();
    await expect(
      memberPage.getByText("오류: 없는 분류입니다. 다시 골라 주세요."),
    ).toBeVisible();
    await expect(category).toBeFocused();
    await expect(category.getByRole("option", { name: first })).toHaveCount(0);
    await category.selectOption({ label: "유틸리티" });
    await button(memberPage, "저장").click();
    await expect(memberPage.getByText("저장했습니다.")).toBeVisible();
    await expect(memberPage.getByRole("definition").filter({ hasText: "유틸리티" })).toBeVisible();
  });

  await memberPage.request.delete(new URL(programUrl).pathname.replace("/programs", "/api/programs"), {
    headers: extraHTTPHeaders,
  });
  expect(problems).toEqual([]);
});

test("회원은 403 화면이고 방문자는 로그인하고 돌아온다", async ({ page, browser }, testInfo) => {
  await page.goto("/admin/categories");
  await expect(heading(page, "이 페이지를 볼 권한이 없습니다")).toBeVisible();
  await expect(page.getByRole("link", { name: "분류 관리" })).toHaveCount(0);
  const refused = await page.request.post("/api/admin/categories", {
    headers: extraHTTPHeaders,
    data: { name: `${PREFIX} 회원` },
  });
  expect(refused.status()).toBe(403);

  const { baseURL, viewport } = testInfo.project.use;
  const visitor = await browser.newContext({
    baseURL,
    viewport,
    storageState: { cookies: [], origins: [] },
  });
  const target = await visitor.newPage();
  await target.goto("/admin/categories");
  await expect(heading(target, "로그인")).toBeVisible();
  await target.getByLabel("이메일").fill(adminEmail);
  await target.getByRole("textbox", { name: "비밀번호" }).fill(password);
  await target.getByRole("button", { name: "로그인" }).click();
  await expect(heading(target, "분류 관리")).toBeVisible();
  await visitor.close();
});
