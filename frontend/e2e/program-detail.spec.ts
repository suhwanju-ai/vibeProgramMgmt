import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { expect, type Page, test } from "@playwright/test";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const zip = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), Buffer.alloc(2048)]);
const headers = { Origin: process.env.E2E_ORIGIN! };
const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });

async function create(page: Page, data: object): Promise<string> {
  const response = await page.request.post("/api/programs", {
    headers,
    data: { status: "operating", summary: "상세를 시험하는 프로그램", ...data },
  });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

async function upload(page: Page, id: string, kind: string, filename: string, data: Buffer) {
  const response = await page.request.post(
    `/api/programs/${id}/files?${new URLSearchParams({ kind, filename })}`,
    { headers: { ...headers, "Content-Type": "application/octet-stream" }, data },
  );
  expect(response.status()).toBe(201);
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/** CSP 위반, 화면 오류, 다른 서버로 간 요청을 모은다. */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) problems.push(message.text());
  });
  page.on("request", (request) => {
    if (!request.url().startsWith(headers.Origin)) problems.push(request.url());
  });
  return problems;
}

const hostile = [
  "# 소개 제목",
  "<script>window.hacked = 1</script>",
  '문장 <img src="https://evil.example/a.png" onerror="window.hacked = 1"> 끝',
  "[위험](JaVaScRiPt:window.hacked=1) [상대](/admin/categories) [바깥](https://example.com/a)",
  "![그림](https://evil.example/b.png)",
  "띄어쓰기없는".repeat(30),
  "https://example.com/" + "a".repeat(200),
  "```\n" + "긴 코드 ".repeat(60) + "\n```",
  "- 하나\n- 둘",
].join("\n\n");

/** 이슈 #12: 로컬 프로그램의 상세 */
test("소개를 안전하게 보여 주고 설치 파일을 내려받는다", async ({ page, browser }, testInfo) => {
  const problems = watch(page);
  const name = `${"상세이름".repeat(20)} ${testInfo.project.name}`;
  const longFile = `${"긴이름".repeat(40)}.zip`;
  const tag = `상세태그${"a".repeat(20)}${testInfo.project.name.slice(0, 4)}`;
  const id = await create(page, {
    name,
    type: "local",
    visibility: "public",
    description: hostile,
    features: ["날짜별 폴더 만들기", "b".repeat(200)],
    install_guide: "압축을 풀고 **실행**합니다.",
    usage_guide: "1. 연다\n2. 닫는다",
    tech_stack: ["Python", "React"],
    tags: [tag, "사진"],
    version: "1.2.0",
    supported_os: ["windows", "macos"],
    download_url: `https://${"long-".repeat(10)}host.example.com/get`,
    github_url: `https://github.com/example/detail-${testInfo.project.name}`,
  });
  await upload(page, id, "icon", "i.png", png);
  await upload(page, id, "screenshot", "1.png", png);
  await upload(page, id, "screenshot", "2.png", png);
  await upload(page, id, "installer", longFile, zip);

  await page.goto(`/programs/${id}`);
  await expect(heading(page, name)).toBeVisible();
  await expect(page.getByRole("main").getByRole("heading", { level: 2 })).toHaveText([
    "받기",
    "소개",
    "주요 기능",
    "스크린샷",
    "설치와 실행 방법",
    "사용법",
    "변경 이력",
    "의견과 개선 요청",
    "자동 확인",
    "이용 통계",
    "프로그램 정보",
  ]);
  await expectNoHorizontalScroll(page);
  // 옆의 호스트가 길어도 버튼 글자는 한 줄이다.
  const pageLink = page.getByRole("link", { name: "다운로드 페이지(새 탭)" });
  const lines = await pageLink.evaluate((link) => {
    const range = document.createRange();
    range.selectNodeContents(link);
    return new Set([...range.getClientRects()].map(({ top }) => top)).size;
  });
  expect(lines).toBe(1);

  const about = page.getByRole("region", { name: "소개" });
  await expect(about.getByRole("heading", { level: 3, name: "소개 제목" })).toBeVisible();
  await expect(about.locator("img, script")).toHaveCount(0);
  // 이미지만 있던 문단은 자리도 차지하지 않는다.
  await expect(about.locator("p:empty")).toBeHidden();
  await expect(about.getByRole("link")).toHaveCount(1);
  await expect(about.getByRole("link")).toHaveAttribute("href", "https://example.com/a");
  const code = about.getByRole("region", { name: "코드" });
  await code.focus();
  // 초점이 화면을 옮기는 중에 누른 키는 브라우저가 버리기도 한다. 초점은 그대로 두고 다시 누른다.
  await expect(async () => {
    await expect(code).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect
      .poll(() => code.evaluate((element) => element.scrollLeft), { timeout: 1000 })
      .toBeGreaterThan(0);
  }).toPass({ timeout: 5000 });

  const picture = page.getByAltText(`${name} 스크린샷 2`);
  await picture.scrollIntoViewIfNeeded();
  await expect
    .poll(() => picture.evaluate((element: HTMLImageElement) => element.naturalWidth))
    .toBeGreaterThan(0);

  const sha256 = createHash("sha256").update(zip).digest("hex");
  await expect(page.getByText(sha256)).toBeVisible();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "SHA-256 복사" }).press("Enter");
  await expect(page.getByText("복사했습니다.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(sha256);

  const downloading = page.waitForEvent("download");
  await page.getByRole("link", { name: "다운로드", exact: true }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe(longFile);
  expect((await readFile(await download.path())).equals(zip)).toBe(true);

  // 방문자도 같은 내용을 보지만 공개 범위와 수정, 삭제는 없다.
  const visitor = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const visitorPage = await visitor.newPage();
  await visitorPage.goto(`/programs/${id}`);
  await expect(heading(visitorPage, name)).toBeVisible();
  await expect(visitorPage.getByText(sha256)).toBeVisible();
  await expect(visitorPage.getByText("전체 공개")).toHaveCount(0);
  await expect(visitorPage.getByRole("link", { name: "수정" })).toHaveCount(0);
  await expect(visitorPage.getByRole("button", { name: "삭제" })).toHaveCount(0);
  await visitor.close();

  await page.getByRole("link", { name: tag }).click();
  await expect(heading(page, "프로그램")).toBeFocused();
  await expect(page.getByRole("link", { name })).toBeVisible();

  expect(await page.evaluate(() => "hacked" in window)).toBe(false);
  expect(problems).toEqual([]);
  await page.request.delete(`/api/programs/${id}`, { headers });
});

/** 이슈 #12: 종류마다 다른 버튼과 비어 있는 상세 */
test("웹사이트와 앱의 버튼을 보여 준다", async ({ page }, testInfo) => {
  const website = await create(page, {
    name: `상세 웹 ${testInfo.project.name}`,
    type: "website",
    website_url: "https://example.com/start",
  });
  await page.goto(`/programs/${website}`);
  await expect(page.getByRole("link", { name: "바로 가기(새 탭)" })).toHaveAttribute(
    "href",
    "https://example.com/start",
  );
  await expect(page.getByText("example.com", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "받기" })).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await page.getByRole("link", { name: "소개 추가하기" }).click();
  await expect(heading(page, "프로그램 수정")).toBeFocused();

  const app = await create(page, {
    name: `상세 앱 ${testInfo.project.name}`,
    type: "app",
    store_urls: { google_play: "https://play.google.com/a", app_store: "https://apps.apple.com/b" },
  });
  await page.goto(`/programs/${app}`);
  await expect(page.getByRole("link", { name: "Google Play로 이동(새 탭)" })).toBeVisible();
  await expect(page.getByRole("link", { name: "App Store로 이동(새 탭)" })).toBeVisible();
  await expect(page.getByRole("link", { name: /다른 스토어/ })).toHaveCount(0);

  for (const id of [website, app]) await page.request.delete(`/api/programs/${id}`, { headers });
});

/** 이슈 #7에서 넘어온 Markdown 미리보기 (D-10) */
test("양식에서 Markdown을 미리 본다", async ({ page }) => {
  const problems = watch(page);
  await page.goto("/programs/new");
  const input = page.getByRole("textbox", { name: "상세 소개" });
  const toggle = page.getByRole("button", { name: "상세 소개 미리보기" });
  await input.fill(hostile);
  await toggle.press("Enter");

  const preview = page.getByRole("region", { name: "상세 소개 미리보기 결과" });
  await expect(preview.getByRole("heading", { level: 3, name: "소개 제목" })).toBeVisible();
  await expect(preview.locator("img, script")).toHaveCount(0);
  await expect(input).toBeHidden();
  await expect(toggle).toBeFocused();
  await expectNoHorizontalScroll(page);

  await toggle.press("Enter");
  await expect(input).toHaveValue(hostile);
  expect(await page.evaluate(() => "hacked" in window)).toBe(false);
  expect(problems).toEqual([]);
});
