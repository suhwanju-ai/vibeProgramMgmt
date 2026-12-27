import {
  type Browser,
  type BrowserContext,
  expect,
  type Page,
  test,
  type TestInfo,
} from "@playwright/test";

const password = process.env.E2E_PASSWORD!;
const adminEmail = process.env.E2E_ADMIN_EMAIL!;
const extraHTTPHeaders = { Origin: process.env.E2E_ORIGIN! };
const SUSPENDED = "정지된 회원 · 관리자만 볼 수 있음";

const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

const newContext = (browser: Browser, { project }: TestInfo): Promise<BrowserContext> =>
  browser.newContext({
    baseURL: project.use.baseURL,
    viewport: project.use.viewport,
    extraHTTPHeaders,
    locale: "ko-KR",
    storageState: { cookies: [], origins: [] },
  });

/** 로그인은 IP마다 15분에 100번뿐이라 시험마다 관리자는 한 번만 로그인한다. */
async function logIn(context: BrowserContext, email: string) {
  const login = await context.request.post("/api/auth/login", { data: { email, password } });
  expect(login.ok()).toBe(true);
}

function watch(page: Page, problems: string[]) {
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) problems.push(message.text());
  });
}

/** 이슈 #22 완료 조건: 회원을 조회, 승인, 정지하고, 모든 프로그램을 조회, 수정, 삭제한다. */
test("회원을 승인하고 정지하고, 그 회원의 프로그램을 고치고 지운다", async ({
  browser,
}, testInfo) => {
  test.slow();
  const width = testInfo.project.name;
  const run = `e2e-manage-${width}`;
  const name = `같은 이름 ${width}`;
  const email = `${run}-first@example.com`;
  const first = `${name}(${email})`;
  const second = `${name}(${run}-second@example.com)`;
  const problems: string[] = [];

  const admin = await newContext(browser, testInfo);
  await logIn(admin, adminEmail);
  const page = await admin.newPage();
  watch(page, problems);
  const other = await newContext(browser, testInfo);
  const memberPage = await other.newPage();
  watch(memberPage, problems);

  const rows = page.getByRole("table").getByRole("row").filter({ has: page.getByRole("cell") });
  const row = (text: string) => rows.filter({ hasText: text });
  const search = page.getByRole("searchbox");
  const status = page.getByLabel("상태");
  const notice = (text: string) => page.getByRole("status").filter({ hasText: text });

  await test.step("메뉴로 열고 이름이 같은 회원을 이메일로 구분한다", async () => {
    await page.goto("/");
    const menu = page.getByRole("navigation", { name: "주 메뉴" });
    if (width === "360px") {
      await menu.getByRole("button", { name: "관리" }).click();
      await expect(menu.getByRole("link", { name: "연동과 한도" })).toBeInViewport({ ratio: 1 });
    }
    await menu.getByRole("link", { name: "회원 관리" }).click();
    await expect(heading(page, "회원 관리")).toBeFocused();
    await expect(page.getByText(/승인을 기다리는 회원이 \d+명 있습니다\./)).toBeVisible();
    await search.fill(run.toUpperCase());
    await expect(notice("회원 3명")).toBeVisible();
    await expect(search).toBeFocused();
    await expect(button(page, `${first} 승인`)).toBeVisible();
    await expect(button(page, `${second} 승인`)).toBeVisible();
    await expectNoHorizontalScroll(page);
  });

  if (width === "1280px") {
    await test.step("표가 바뀌는 너비에서도 가로 스크롤이 없다", async () => {
      for (const size of [768, 1079, 1080]) {
        await page.setViewportSize({ width: size, height: 800 });
        await expectNoHorizontalScroll(page);
        const isTable = await rows.first().evaluate((tr) => getComputedStyle(tr).display);
        expect(isTable).toBe(size >= 1080 ? "table-row" : "flex");
      }
      await page.setViewportSize(testInfo.project.use.viewport!);
    });
  }

  await test.step("Enter를 연달아 눌러도 승인되지 않는다", async () => {
    await status.selectOption({ label: "승인 대기" });
    await expect(notice("회원 2명")).toBeVisible();
    await button(page, `${first} 승인`).focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: `${name}님의 가입을 승인할까요?` });
    await expect(dialog.getByText(email)).toBeVisible();
    await expect(button(page, "취소")).toBeFocused();
    await expectNoHorizontalScroll(page);
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(button(page, `${first} 승인`)).toBeFocused();
    await expect(notice("회원 2명")).toBeVisible();
  });

  await test.step("승인하면 줄이 빠지고 알림으로 초점이 간다", async () => {
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    const message = notice(`${name}님(${email})의 가입을 승인했습니다.`);
    await expect(message).toBeFocused();
    await expect(notice("회원 1명")).toBeVisible();
    await expect(message).toBeFocused();
    await expect(message).toBeInViewport();
  });

  await test.step("거절하면 0명이 되고, 모든 상태에서는 정지로 남는다", async () => {
    await button(page, `${second} 가입 거절`).click();
    await button(page, "가입 거절").click();
    await expect(notice("의 가입을 거절했습니다.")).toBeFocused();
    await expect(notice("조건에 맞는 회원이 없습니다.")).toBeVisible();
    await status.selectOption({ label: "모든 상태" });
    await expect(row(`${run}-second`)).toContainText("정지");
    await expect(notice("의 가입을 거절했습니다.")).toHaveCount(0);
  });

  const programName = `${run} 도구`;
  let programId = "";
  await test.step("승인한 회원이 로그인해 프로그램을 등록한다", async () => {
    await logIn(other, email);
    const created = await other.request.post("/api/programs", {
      data: {
        name: programName,
        type: "local",
        summary: "관리 시험",
        status: "operating",
        visibility: "public",
      },
    });
    expect(created.status()).toBe(201);
    programId = ((await created.json()) as { id: string }).id;
    await memberPage.goto("/my/programs");
    await expect(heading(memberPage, "내 프로그램")).toBeVisible();
  });

  await test.step("재설정 링크를 한 번 보여 주고 닫으면 버린다", async () => {
    await admin.grantPermissions(["clipboard-read", "clipboard-write"]);
    await button(page, `${first} 재설정 링크`).click();
    await expect(button(page, "취소")).toBeFocused();
    await button(page, "링크 만들기").click();
    const title = page.getByRole("heading", { name: "재설정 링크를 만들었습니다" });
    await expect(title).toBeFocused();
    await expectNoHorizontalScroll(page);
    const input = page.getByRole("textbox", { name: "재설정 링크" });
    const url = await input.inputValue();
    expect(url).toContain("/reset-password#token=");
    await page.keyboard.press("Tab");
    await expect(input).toBeFocused();
    expect(await page.evaluate(() => getSelection()?.toString())).toBe(url);
    await button(page, "링크 복사").click();
    await expect(page.getByText("복사했습니다.", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);

    await page.keyboard.press("Escape");
    await expect(button(page, `${first} 재설정 링크`)).toBeFocused();
    const token = url.split("#token=")[1]!;
    const left = await page.evaluate(() =>
      [location.href, JSON.stringify(localStorage), JSON.stringify(sessionStorage)].join(),
    );
    expect(left).not.toContain(token);
    expect(await page.content()).not.toContain(token);
  });

  await test.step("정지하면 회원은 다음 동작에서 로그인 화면으로 간다", async () => {
    await button(page, `${first} 정지`).click();
    await expect(page.getByRole("dialog")).toContainText("모든 기기에서 로그아웃되고");
    await expectNoHorizontalScroll(page);
    await button(page, "정지").click();
    await expect(notice(`${name}님(${email})을 정지했습니다.`)).toBeVisible();
    await expect(row(email).locator('[data-action="name"]')).toBeFocused();

    await memberPage.getByRole("link", { name: "프로그램 등록" }).first().click();
    await expect(heading(memberPage, "로그인")).toBeVisible();
  });

  await test.step("그 회원의 프로그램에 정지 표시가 있다", async () => {
    await page.getByRole("link", { name: `${first} 프로그램 보기`, exact: true }).click();
    await expect(heading(page, "프로그램 관리")).toBeFocused();
    await expect(notice("프로그램 1개")).toBeVisible();
    await expect(button(page, `등록자: ${name} 조건 지우기`)).toBeVisible();
    await expect(row(programName)).toContainText("전체 공개");
    await expect(row(programName)).toContainText(SUSPENDED);
    await expectNoHorizontalScroll(page);
    if (width === "1280px") {
      for (const size of [768, 1080]) {
        await page.setViewportSize({ width: size, height: 800 });
        await expectNoHorizontalScroll(page);
      }
      await page.setViewportSize(testInfo.project.use.viewport!);
    }
    await page.getByRole("link", { name: programName, exact: true }).click();
    await expect(heading(page, programName)).toBeFocused();
    await expect(page.getByText(SUSPENDED)).toBeVisible();
    await page.goBack();
  });

  await test.step("관리자가 고치고 조건이 남은 목록으로 돌아온다", async () => {
    await page.getByRole("link", { name: `${programName} 수정` }).click();
    await expect(heading(page, "프로그램 수정")).toBeFocused();
    await page.getByLabel("상태").selectOption({ label: "중단" });
    await button(page, "저장").click();
    await expect(heading(page, programName)).toBeFocused();
    await page.goBack();
    await expect(heading(page, "프로그램 관리")).toBeVisible();
    await expect(page).toHaveURL(/owner_id=/);
    await expect(row(programName)).toContainText("중단");
  });

  await test.step("정지를 풀면 표시가 사라지고 회원이 다시 로그인한다", async () => {
    await page.goto(`/admin/members?q=${email}`);
    await button(page, `${first} 정지 해제`).click();
    await expect(page.getByRole("dialog")).toContainText(
      "가입을 거절했던 사람이라면 가입이 승인됩니다.",
    );
    await button(page, "정지 해제").click();
    await expect(notice("의 정지를 해제했습니다.")).toBeVisible();
    await expect(row(email)).toContainText("활성");
    await logIn(other, email);
    await page.getByRole("link", { name: `${first} 프로그램 보기`, exact: true }).click();
    await expect(row(programName)).toContainText("전체 공개");
    await expect(row(programName)).not.toContainText(SUSPENDED);
  });

  await test.step("목록에서 지우면 목록에 남고 알림으로 초점이 간다", async () => {
    await button(page, `${programName} 삭제`).click();
    const dialog = page.getByRole("dialog", { name: `${programName} 프로그램을 삭제할까요?` });
    await expect(button(page, "취소")).toBeFocused();
    await expect(dialog).toContainText(`등록자 ${name}`);
    await expect(dialog).toContainText("등록한 회원에게 알림이 가지 않습니다.");
    await page.keyboard.press("Escape");
    await expect(button(page, `${programName} 삭제`)).toBeFocused();
    await page.keyboard.press("Enter");
    await button(page, "프로그램 삭제").click();
    await expect(notice(`${programName} 프로그램을 삭제했습니다.`)).toBeFocused();
    await expect(notice("선택한 회원이 등록한 프로그램이 없습니다.")).toBeVisible();
    await expect(page).toHaveURL(/owner_id=/);
    expect((await admin.request.get(`/api/programs/${programId}`)).status()).toBe(404);
  });

  await Promise.all([admin.close(), other.close()]);
  expect(problems).toEqual([]);
});

test("회원은 두 화면 모두 403이고 관리자 메뉴가 없다", async ({ page }) => {
  for (const path of ["/admin/members", "/admin/programs"]) {
    await page.goto(path);
    await expect(heading(page, "이 페이지를 볼 권한이 없습니다")).toBeVisible();
    await expect(page.getByRole("link", { name: "회원 관리" })).toHaveCount(0);
  }
  expect((await page.request.get("/api/admin/users")).status()).toBe(403);
});
