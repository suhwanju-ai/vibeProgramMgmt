import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

const headers = { Origin: process.env.E2E_ORIGIN! };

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
    headers,
    data: { type: "local", summary: "목록 시험", status: "operating", ...data },
  });
  expect(response.status()).toBe(201);
}

/** 이슈 #11: 검색 → 조건 → 정렬 → 뒤로 가기 → 쪽 이동, 방문자에게는 전체 공개만 */
test("목록에서 프로그램을 찾는다", async ({ page, browser }, testInfo) => {
  test.slow();
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) problems.push(message.text());
  });
  const { baseURL, viewport } = testInfo.project.use;
  const narrow = viewport!.width < 768;
  const run = `목록${testInfo.project.name}${Date.now()}`;
  const longTag = "긴태그".repeat(10);
  const longName = `${run} ${"W".repeat(99 - run.length)}`;

  await create(page.request, {
    name: longName,
    type: "app",
    visibility: "public",
    tags: [longTag, "사진", "a", "b", "c"],
  });
  await create(page.request, {
    name: `${run} 나`,
    status: "stopped",
    visibility: "members",
    tags: ["사진"],
  });
  await create(page.request, { name: `${run} 가`, tags: ["정리"] });

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "프로그램" })).toBeVisible();
  const search = page.getByRole("searchbox", { name: "이름 또는 한 줄 소개 검색" });
  await search.fill(run);
  // 다른 프로그램이 없으면 검색하기 전에도 3개다.
  await expect(page).toHaveURL(/\?q=/);
  await expect(result(page)).toHaveText("프로그램 3개");
  await expect(search).toBeFocused();
  // 최근 수정순
  await expect(cards(page)).toHaveText([`${run} 가`, `${run} 나`, longName]);
  await expect(page.getByText("비공개", { exact: true })).toBeVisible();
  await expect(page.getByText("외 1개")).toBeVisible();
  if (narrow) {
    // 태그 링크는 카드 위에 있지만 아래쪽 탭보다는 아래에 있다.
    const covered = await page.getByRole("link", { name: longTag }).evaluate((tag) => {
      window.scrollBy(0, tag.getBoundingClientRect().top - window.innerHeight + 40);
      const { left, top } = tag.getBoundingClientRect();
      return Boolean(document.elementFromPoint(left + 10, top + 10)?.closest("nav"));
    });
    expect(covered).toBe(true);
  }
  await expectNoHorizontalScroll(page);

  const openFilters = async () => {
    const toggle = page.getByRole("button", { name: /^필터/ });
    if (!narrow) return expect(toggle).toBeHidden();
    await expect(page.getByLabel("종류")).toBeHidden();
    await toggle.click();
  };
  await openFilters();
  await page.getByRole("textbox", { name: "태그" }).fill("사진");
  await page.getByRole("textbox", { name: "태그" }).press("Enter");
  await expect(result(page)).toHaveText("프로그램 2개");
  await page.getByLabel("상태").selectOption({ label: "중단" });
  await expect(cards(page)).toHaveText([`${run} 나`]);
  await expectNoHorizontalScroll(page);
  expect(new URL(page.url()).searchParams.toString()).toBe(
    new URLSearchParams({ q: run, status: "stopped", tag: "사진" }).toString(),
  );

  // 주소로 다시 열고, 뒤로 간다.
  await page.reload();
  await expect(cards(page)).toHaveText([`${run} 나`]);
  await expect(search).toHaveValue(run);
  await page.goBack();
  await expect(result(page)).toHaveText("프로그램 2개");

  await page.getByRole("button", { name: "태그: 사진 조건 지우기" }).click();
  await expect(result(page)).toHaveText("프로그램 3개");
  await expect(result(page)).toBeFocused();
  await page.getByLabel("정렬").selectOption({ label: "이름순" });
  await expect(cards(page)).toHaveText([longName, `${run} 가`, `${run} 나`]);

  await test.step("카드의 빈 곳은 상세로, 태그는 조건으로 간다", async () => {
    const card = page.getByRole("listitem").filter({ hasText: `${run} 가` });
    await card.getByRole("link", { name: "정리" }).click();
    await expect(cards(page)).toHaveText([`${run} 가`]);
    // 이름 링크의 누르는 영역이 글자를 덮고 있다.
    await card.getByText("등록자 시험 회원").click({ force: true });
    await expect(page.getByRole("heading", { level: 1, name: `${run} 가` })).toBeFocused();
    await page.goBack();
    await expect(cards(page)).toHaveText([`${run} 가`]);
  });

  await test.step("없는 조건과 틀린 주소", async () => {
    await page.goto(`/?q=${run}&type=website&status=abc`);
    await expect(result(page)).toHaveText("조건에 맞는 프로그램이 없습니다.");
    await expectNoHorizontalScroll(page);
  });

  await test.step("방문자에게는 전체 공개만 보인다", async () => {
    const visitor = await browser.newContext({
      baseURL,
      viewport,
      storageState: { cookies: [], origins: [] },
    });
    const target = await visitor.newPage();
    await target.goto(`/?q=${run}`);
    await expect(result(target)).toHaveText("프로그램 1개");
    await expect(cards(target)).toHaveText([longName]);
    await expect(target.getByText("전체 공개", { exact: true })).toHaveCount(0);
    await expect(target.getByText(/나|가$/).filter({ hasText: run })).toHaveCount(0);
    await expectNoHorizontalScroll(target);
    await visitor.close();
  });

  await test.step("쪽을 옮기면 결과 수로 간다", async () => {
    for (let number = 0; number < 23; number++) {
      await create(page.request, { name: `${run} 다${number}` });
    }
    await page.goto(`/?q=${run}`);
    await expect(cards(page)).toHaveCount(24);
    const nav = page.getByRole("navigation", { name: "쪽 이동" });
    await expect(nav.getByText("1 / 2쪽")).toBeVisible({ visible: narrow });
    await nav.getByRole("link", { name: "다음" }).click();
    await expect(cards(page)).toHaveCount(2);
    await expect(result(page)).toBeFocused();
    await expect(result(page)).toBeInViewport();
    await expectNoHorizontalScroll(page);
    await page.goBack();
    await expect(cards(page)).toHaveCount(24);
  });

  expect(problems).toEqual([]);
});
