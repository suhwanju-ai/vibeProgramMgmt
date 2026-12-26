import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

const password = process.env.E2E_PASSWORD!;
const adminEmail = process.env.E2E_ADMIN_EMAIL!;
// server.py가 만든다.
const otherEmail = "e2e-list-other@example.com";
const extraHTTPHeaders = { Origin: process.env.E2E_ORIGIN! };

const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });
const cards = (page: Page) => page.getByRole("main").getByRole("heading", { level: 2 });
const result = (page: Page) => page.getByRole("status").filter({ hasText: /./ });

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function create(request: APIRequestContext, data: Record<string, unknown>) {
  const response = await request.post("/api/programs", {
    headers: extraHTTPHeaders,
    data: { type: "local", summary: "내 프로그램 시험", status: "operating", ...data },
  });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

/** 이슈 #13: 공개 범위와 관계없이 본인 것만 → 거르기 → 수정 → 저장 공간 → 삭제하고 돌아오기 */
test("내 프로그램에 본인 것만 공개 범위와 관계없이 모인다", async ({ page, browser }, testInfo) => {
  test.slow();
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) problems.push(message.text());
  });
  const { baseURL, viewport } = testInfo.project.use;
  const narrow = viewport!.width < 768;
  const run = `내것${testInfo.project.name}${Date.now()}`;
  const longName = `${run} ${"W".repeat(99 - run.length)}`;
  const newContext = () =>
    browser.newContext({
      baseURL,
      viewport,
      extraHTTPHeaders,
      storageState: { cookies: [], origins: [] },
    });
  const logIn = async (email: string) => {
    const context = await newContext();
    const response = await context.request.post("/api/auth/login", { data: { email, password } });
    expect(response.ok()).toBe(true);
    return context;
  };

  await create(page.request, { name: longName, visibility: "public", tags: ["긴태그".repeat(10)] });
  await create(page.request, { name: `${run} 회원`, visibility: "members", tags: ["정리"] });
  const privateId = await create(page.request, { name: `${run} 비공개`, visibility: "private" });
  const other = await logIn(otherEmail);
  await create(other.request, { name: `${run} 남의 것`, visibility: "public" });

  await page.goto("/");
  const menu = page.getByRole("navigation", { name: "주 메뉴" });
  await menu.getByRole("link", { name: "내 프로그램" }).click();
  await expect(heading(page, "내 프로그램")).toBeFocused();
  await expect(menu.getByRole("link", { name: "내 프로그램" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.getByText(/ \/ 2GB 사용$/)).toBeVisible();

  await page.getByRole("searchbox", { name: "이름 또는 한 줄 소개 검색" }).fill(run);
  await expect(page).toHaveURL(/\/my\/programs\?q=/);
  await expect(result(page)).toHaveText("프로그램 3개");
  await expect(cards(page)).toHaveText([`${run} 비공개`, `${run} 회원`, longName]);
  await expectNoHorizontalScroll(page);

  await test.step("공개 범위로 거르고 뒤로 간다", async () => {
    if (narrow) await page.getByRole("button", { name: /^필터/ }).click();
    for (const [label, name] of [
      ["비공개", `${run} 비공개`],
      ["회원 공개", `${run} 회원`],
      ["전체 공개", longName],
    ] as const) {
      await page.getByLabel("공개 범위", { exact: true }).selectOption({ label });
      await expect(cards(page)).toHaveText([name]);
    }
    await expectNoHorizontalScroll(page);
    await page.goBack();
    await expect(cards(page)).toHaveText([`${run} 회원`]);
    await page.getByRole("button", { name: "공개 범위: 회원 공개 조건 지우기" }).click();
    await expect(result(page)).toHaveText("프로그램 3개");
  });

  await test.step("카드의 태그는 이 화면 안에서 거르고, 수정은 키보드로 연다", async () => {
    await page.getByRole("link", { name: "정리", exact: true }).click();
    await expect(cards(page)).toHaveText([`${run} 회원`]);
    expect(new URL(page.url()).pathname).toBe("/my/programs");
    await page.getByRole("link", { name: `${run} 회원`, exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "정리", exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: `${run} 회원 수정` })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(heading(page, "프로그램 수정")).toBeFocused();
    await expect(page.getByLabel("이름")).toHaveValue(`${run} 회원`);
  });

  await test.step("올린 파일만큼 저장 공간이 늘고, 삭제하면 돌아와 줄어든다", async () => {
    const usage = page.getByText(/ \/ 2GB 사용$/);
    await page.goto(`/my/programs?q=${run}`);
    const before = await usage.innerText();
    const zip = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), Buffer.alloc(3 * 1024 ** 2)]);
    const upload = await page.request.post(
      `/api/programs/${privateId}/files?kind=installer&filename=my.zip`,
      {
        headers: { ...extraHTTPHeaders, "Content-Type": "application/octet-stream" },
        data: zip,
      },
    );
    expect(upload.status()).toBe(201);
    await page.reload();
    await expect(usage).toHaveText(/^3(\.\d)?MB \/ 2GB 사용$/);
    expect(await usage.innerText()).not.toBe(before);

    await page.getByRole("link", { name: `${run} 비공개`, exact: true }).click();
    await page.getByRole("button", { name: "삭제" }).click();
    await page.getByRole("button", { name: "프로그램 삭제" }).click();
    await expect(heading(page, "내 프로그램")).toBeFocused();
    await expect(page).toHaveURL("/my/programs");
    await expect(page.getByText(`${run} 비공개 프로그램을 삭제했습니다.`)).toBeVisible();
    await expect(usage).toHaveText(before);
    await expect(page.getByRole("link", { name: `${run} 회원`, exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: `${run} 비공개`, exact: true })).toHaveCount(0);
  });

  await test.step("관리자에게도 본인 것만 나온다", async () => {
    const admin = await logIn(adminEmail);
    const target = await admin.newPage();
    await target.goto(`/?q=${run}`);
    await expect(result(target)).toHaveText("프로그램 3개");
    await target.goto(`/my/programs?q=${run}`);
    await expect(result(target)).toHaveText("조건에 맞는 프로그램이 없습니다.");
    await expectNoHorizontalScroll(target);
    await admin.close();
  });

  await test.step("방문자는 로그인하고 돌아온다", async () => {
    const visitor = await newContext();
    const target = await visitor.newPage();
    await target.goto(`/my/programs?q=${run}&visibility=public`);
    await expect(heading(target, "로그인")).toBeVisible();
    await target.getByLabel("이메일").fill(otherEmail);
    await target.getByRole("textbox", { name: "비밀번호" }).fill(password);
    await target.getByRole("button", { name: "로그인" }).click();
    await expect(cards(target)).toHaveText([`${run} 남의 것`]);
    await visitor.close();
  });

  await other.close();
  expect(problems).toEqual([]);
});

/** 쿠키는 탭끼리 함께 쓴다. 로그인한 사람이 바뀌면 열려 있던 화면도 새 사람의 것만 보여야 한다. */
test("다른 탭에서 회원이 바뀌면 이전 회원의 프로그램이 남지 않는다", async ({
  browser,
}, testInfo) => {
  const { baseURL, viewport } = testInfo.project.use;
  const context = await browser.newContext({
    baseURL,
    viewport,
    extraHTTPHeaders,
    storageState: { cookies: [], origins: [] },
  });
  const logIn = async (email: string) => {
    const response = await context.request.post("/api/auth/login", { data: { email, password } });
    expect(response.ok()).toBe(true);
  };
  const run = `바뀜${testInfo.project.name}${Date.now()}`;

  await logIn(adminEmail);
  await create(context.request, { name: `${run} 관리자 것`, visibility: "private" });
  await logIn(otherEmail);
  for (const visibility of ["private", "members", "public"]) {
    await create(context.request, { name: `${run} ${visibility}`, visibility });
  }

  const page = await context.newPage();
  await page.goto(`/my/programs?q=${run}`);
  await expect(result(page)).toHaveText("프로그램 3개");

  await logIn(adminEmail);
  await page.getByLabel("정렬").selectOption({ label: "이름순" });
  await expect(cards(page)).toHaveText([`${run} 관리자 것`]);
  await expect(result(page)).toHaveText("프로그램 1개");
  // 이전 회원이 받아 두었던 조건으로 돌아가도 새 회원의 것만 나온다.
  await page.goBack();
  await expect(page).not.toHaveURL(/sort=/);
  await expect(cards(page)).toHaveText([`${run} 관리자 것`]);
  await context.close();
});
