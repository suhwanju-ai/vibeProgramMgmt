import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";

import { type APIRequestContext, expect, type Locator, type Page, test } from "@playwright/test";

const password = process.env.E2E_PASSWORD!;
const adminEmail = process.env.E2E_ADMIN_EMAIL!;
// server.py가 만든다.
const otherEmail = "e2e-list-other@example.com";
const suspendedEmail = "e2e-list-suspended@example.com";
const headers = { Origin: process.env.E2E_ORIGIN! };

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const zip = (size: number) => Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), randomBytes(size)]);
const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
const downloads = (page: Page) => page.getByRole("region", { name: "받기" });

async function create(request: APIRequestContext, data: object): Promise<string> {
  const response = await request.post("/api/programs", {
    headers,
    data: { status: "operating", summary: "상세 확인", ...data },
  });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

async function upload(
  request: APIRequestContext,
  id: string,
  kind: string,
  filename: string,
  data: Buffer,
) {
  const response = await request.post(
    `/api/programs/${id}/files?${new URLSearchParams({ kind, filename })}`,
    { headers: { ...headers, "Content-Type": "application/octet-stream" }, data },
  );
  expect(response.status()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

/** 버튼을 눌러 받은 파일 */
async function download(page: Page, link: Locator) {
  const downloading = page.waitForEvent("download");
  await link.click();
  const file = await downloading;
  return { name: file.suggestedFilename(), data: await readFile(await file.path()) };
}

/** 이슈 #12 완료 조건 1. 방문자가 서버의 값을 모두 본다. */
test("등록한 내용을 모두 보여 준다", async ({ page, browser }, testInfo) => {
  const name = `내용 ${testInfo.project.name}`;
  const categories = await page.request.get("/api/categories");
  const { items } = (await categories.json()) as { items: { id: string; name: string }[] };
  const github = `https://github.com/example/info-${testInfo.project.name}`;
  const id = await create(page.request, {
    name,
    type: "local",
    visibility: "public",
    category_id: items.find((category) => category.name === "유틸리티")!.id,
    description: "소개 글",
    features: ["기능 하나", "기능 둘"],
    install_guide: "설치 글",
    usage_guide: "사용 글",
    tech_stack: ["Python", "C++, Qt"],
    tags: ["나", "가"],
    version: "1.2.0-beta",
    supported_os: ["windows", "ios"],
    github_url: `${github}.git`,
  });
  const shots = [
    await upload(page.request, id, "screenshot", "1.png", png),
    await upload(page.request, id, "screenshot", "2.png", png),
  ];

  const { baseURL, viewport } = testInfo.project.use;
  const storageState = { cookies: [], origins: [] };
  const context = await browser.newContext({ baseURL, viewport, storageState });
  const visitor = await context.newPage();
  await visitor.goto(`/programs/${id}`);
  await expect(heading(visitor, name)).toBeVisible();
  for (const text of ["로컬 프로그램", "상세 확인", "운영 중"]) {
    await expect(visitor.getByRole("main").getByText(text, { exact: true })).toBeVisible();
  }
  const panel = (title: string) => visitor.getByRole("region", { name: title, exact: true });
  await expect(panel("소개")).toContainText("소개 글");
  await expect(panel("주요 기능").getByRole("listitem")).toHaveText(["기능 하나", "기능 둘"]);
  await expect(panel("설치와 실행 방법")).toContainText("설치 글");
  await expect(panel("사용법")).toContainText("사용 글");
  const images = panel("스크린샷").getByRole("img");
  await expect(images).toHaveCount(2);
  for (const [index, shot] of shots.entries()) {
    await expect(images.nth(index)).toHaveAttribute("src", `/api/files/${shot}`);
  }
  const date = /^\d{4}년 \d{1,2}월 \d{1,2}일$/;
  const rows: [string, string | RegExp][] = [
    ["등록자", "시험 회원"],
    ["버전", "1.2.0-beta"],
    ["분류", "유틸리티"],
    ["지원 OS", "Windows, iOS"],
    ["기술 스택", "PythonC++, Qt"],
    ["태그", "가나"],
    ["GitHub", "GitHub 저장소(새 탭)"],
    ["등록일", date],
    ["최근 수정일", date],
  ];
  const info = panel("프로그램 정보");
  await expect(info.locator("dt")).toHaveText(rows.map(([title]) => title));
  await expect(info.locator("dd")).toHaveText(rows.map(([, value]) => value));
  await expect(info.getByRole("link", { name: /GitHub/ })).toHaveAttribute("href", github);
  await context.close();
  await page.request.delete(`/api/programs/${id}`, { headers });
});

const website = "https://example.com/start";
const page_url = "https://download.example.com/get";
const play = "https://play.google.com/store/apps/details?id=a";
const apple = "https://apps.apple.com/b";
const other = "https://store.example.com/c";
// 종류에 맞지 않는 값까지 모두 보낸다. 서버가 버린다.
const everything = {
  website_url: website,
  download_url: page_url,
  store_urls: { google_play: play, app_store: apple, other },
};
const GO = "바로 가기(새 탭)";
const PAGE = "다운로드 페이지(새 탭)";
const PLAY = "Google Play로 이동(새 탭)";
const APPLE = "App Store로 이동(새 탭)";
const OTHER = "다른 스토어로 이동(새 탭)";

/** 이슈 #12 완료 조건 2. 버튼은 [글자, 주소]이고 화면 순서다. */
const cases: { title: string; data: object; installers?: number; buttons: [string, string][] }[] = [
  { title: "웹사이트", data: { type: "website", ...everything }, buttons: [[GO, website]] },
  { title: "로컬, 받을 것 없음", data: { type: "local" }, buttons: [] },
  { title: "로컬, 페이지만", data: { type: "local", ...everything }, buttons: [[PAGE, page_url]] },
  { title: "로컬, 설치 파일만", data: { type: "local" }, installers: 1, buttons: [] },
  {
    title: "로컬, 모두",
    data: { type: "local", ...everything },
    installers: 2,
    buttons: [[PAGE, page_url]],
  },
  { title: "앱, 받을 것 없음", data: { type: "app" }, buttons: [] },
  {
    title: "앱, 스토어 하나",
    data: { type: "app", store_urls: { app_store: apple } },
    buttons: [[APPLE, apple]],
  },
  { title: "앱, 설치 파일만", data: { type: "app" }, installers: 1, buttons: [] },
  {
    title: "앱, 모두",
    data: { type: "app", ...everything },
    installers: 2,
    buttons: [
      [PLAY, play],
      [APPLE, apple],
      [OTHER, other],
    ],
  },
];

test("종류마다 있는 값의 버튼만 보여 준다", async ({ page }, testInfo) => {
  test.slow();
  for (const { title, data, installers = 0, buttons } of cases) {
    await test.step(title, async () => {
      const name = `버튼 ${title} ${testInfo.project.name}`;
      const id = await create(page.request, { name, ...data });
      const files: string[] = [];
      for (let index = 1; index <= installers; index++) {
        files.push(await upload(page.request, id, "installer", `f${index}.zip`, zip(10)));
      }
      await page.goto(`/programs/${id}`);
      await expect(heading(page, name)).toBeVisible();

      const outside = page.getByRole("main").getByRole("link", { name: "(새 탭)" });
      await expect(outside).toHaveText(buttons.map(([text]) => text));
      for (const [text, url] of buttons) {
        const link = page.getByRole("link", { name: text, exact: true });
        await expect(link).toHaveAttribute("href", url);
        await expect(link).toHaveAttribute("target", "_blank");
        await expect(link).toHaveAttribute("rel", "noopener noreferrer nofollow");
        await expect(page.getByText(new URL(url).host, { exact: true })).toBeVisible();
      }
      const isWebsite = title === "웹사이트";
      await expect(downloads(page)).toHaveCount(
        !isWebsite && installers + buttons.length > 0 ? 1 : 0,
      );
      const links = page.locator("a[download]");
      await expect(links).toHaveCount(installers);
      for (const [index, file] of files.entries()) {
        await expect(links.nth(index)).toHaveText("다운로드");
        await expect(links.nth(index)).toHaveAttribute("href", `/api/files/${file}`);
      }
      await expect(page.getByText(/악성 코드 검사를 하지 않습니다/)).toHaveCount(
        installers ? 1 : 0,
      );
      await page.request.delete(`/api/programs/${id}`, { headers });
    });
  }
});

/** 이슈 #12 완료 조건 3: 화면에서 올린 원본, 보이는 SHA-256, 받은 파일이 모두 같다. */
test("올린 설치 파일의 SHA-256이 받은 파일과 같다", async ({ page }, testInfo) => {
  const name = `해시 ${testInfo.project.name}`;
  const id = await create(page.request, { name, type: "local" });
  const files = [
    { name: "설치 파일 1.2.0 (최종).zip", mimeType: "application/zip", buffer: zip(3 * 1024 ** 2) },
    { name: "tool.tar.gz", mimeType: "", buffer: Buffer.concat([Buffer.from([0x1f, 0x8b, 8]), randomBytes(5000)]) },
  ];
  await page.goto(`/programs/${id}/edit`);
  await page.locator("input[type=file][multiple]").last().setInputFiles(files);
  await expect(page.getByRole("button", { name: `${files[1]!.name} 삭제` })).toBeVisible();

  await page.goto(`/programs/${id}`);
  const items = page.getByRole("list", { name: "설치 파일" }).getByRole("listitem");
  await expect(items).toHaveCount(2);
  for (const [index, file] of files.entries()) {
    const item = items.filter({ hasText: file.name });
    const shown = await item.locator("code").textContent();
    expect(shown).toBe(sha256(file.buffer));
    await expect(item).toContainText("등록자 시험 회원");
    await expect(item).toContainText(index === 0 ? "3MB" : "4.9KB");
    const received = await download(
      page,
      item.getByRole("link", { name: `${file.name} 다운로드`, exact: true }),
    );
    expect(received.name).toBe(file.name);
    expect(sha256(received.data)).toBe(shown);
  }
  await page.request.delete(`/api/programs/${id}`, { headers });
});

/** 계약 2.1의 표를 상세 화면, 이미지, 다운로드 버튼에서 확인한다. */
test("볼 수 있는 사람에게만 상세와 파일을 보여 준다", async ({ page, browser }, testInfo) => {
  test.slow();
  const { baseURL, viewport } = testInfo.project.use;
  const newContext = () =>
    browser.newContext({
      baseURL,
      viewport,
      extraHTTPHeaders: headers,
      storageState: { cookies: [], origins: [] },
    });
  const contexts = {
    visitor: await newContext(),
    other: await newContext(),
    suspended: await newContext(),
    admin: await newContext(),
  };
  const logIn = async (who: keyof typeof contexts, email: string) => {
    const response = await contexts[who].request.post("/api/auth/login", {
      data: { email, password },
    });
    expect(response.ok()).toBe(true);
  };
  await logIn("admin", adminEmail);
  await logIn("other", otherEmail);
  await logIn("suspended", suspendedEmail);
  const pages = {
    owner: page,
    visitor: await contexts.visitor.newPage(),
    other: await contexts.other.newPage(),
    suspended: await contexts.suspended.newPage(),
    admin: await contexts.admin.newPage(),
  };
  type Viewer = keyof typeof pages;

  const data = zip(500);
  const prepare = async (request: APIRequestContext, owner: string, visibility: string) => {
    const name = `접근 ${owner} ${visibility} ${testInfo.project.name}`;
    const id = await create(request, { name, visibility, type: "local", description: "소개 글" });
    await upload(request, id, "icon", "i.png", png);
    await upload(request, id, "screenshot", "s.png", png);
    const file = await upload(request, id, "installer", "a.zip", data);
    return { id, name, visibility, file };
  };

  async function check(
    { id, name, file }: Awaited<ReturnType<typeof prepare>>,
    allowed: Viewer[],
    owner: Viewer,
  ) {
    for (const [who, target] of Object.entries(pages) as [Viewer, Page][]) {
      const canSee = allowed.includes(who);
      await test.step(`${name}: ${who} ${canSee ? "보임" : "404"}`, async () => {
        await target.goto(`/programs/${id}`);
        await expect(
          heading(target, canSee ? name : "페이지를 찾을 수 없습니다"),
        ).toBeVisible();
        if (!canSee) {
          await expect(target.getByText(name)).toHaveCount(0);
          await expect(target.locator("main img, a[download]")).toHaveCount(0);
          expect((await target.request.get(`/api/files/${file}`)).status()).toBe(404);
          // 없는 프로그램과 화면이 같다.
          const hidden = await target.getByRole("main").innerText();
          await target.goto(`/programs/${crypto.randomUUID()}`);
          await expect(heading(target, "페이지를 찾을 수 없습니다")).toBeVisible();
          await expect
            .poll(() => target.getByRole("main").innerText())
            .toBe(hidden);
          return;
        }
        await expect(target.getByText("소개 글")).toBeVisible();
        const images = target.locator("main img");
        await expect(images).toHaveCount(2);
        for (const image of await images.all()) {
          await image.scrollIntoViewIfNeeded();
          await expect
            .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
            .toBeGreaterThan(0);
        }
        const link = target.getByRole("link", { name: "다운로드", exact: true });
        expect((await download(target, link)).data.equals(data)).toBe(true);
        const canEdit = who === owner || who === "admin";
        await expect(target.getByRole("link", { name: "수정", exact: true })).toHaveCount(
          canEdit ? 1 : 0,
        );
        await expect(target.getByRole("button", { name: "삭제", exact: true })).toHaveCount(
          canEdit ? 1 : 0,
        );
      });
    }
  }

  const active = [];
  const stopped = [];
  for (const visibility of ["public", "members", "private"]) {
    active.push(await prepare(page.request, "활성", visibility));
    stopped.push(await prepare(contexts.suspended.request, "정지", visibility));
  }
  await check(active[0]!, ["owner", "visitor", "other", "suspended", "admin"], "owner");
  await check(active[1]!, ["owner", "other", "suspended", "admin"], "owner");
  await check(active[2]!, ["owner", "admin"], "owner");

  const users = await contexts.admin.request.get(`/api/admin/users?q=${suspendedEmail}`);
  const { items } = (await users.json()) as { items: { id: string; email: string }[] };
  const suspendedId = items.find(({ email }) => email === suspendedEmail)!.id;
  const setStatus = async (status: string) => {
    const response = await contexts.admin.request.patch(`/api/admin/users/${suspendedId}`, {
      data: { status },
    });
    expect(response.ok()).toBe(true);
  };
  await setStatus("suspended");
  try {
    for (const program of stopped) await check(program, ["admin"], "suspended");
  } finally {
    await setStatus("active");
  }
  for (const { id } of [...active, ...stopped]) {
    await contexts.admin.request.delete(`/api/programs/${id}`);
  }
  await Promise.all(Object.values(contexts).map((context) => context.close()));
});

const markdown = [
  "# 제목 1\n## 제목 2\n### 제목 3\n#### 제목 4",
  "문단 **굵게** *기울임* `코드` [링크](https://example.com/a) <b>HTML</b>\n다음 줄  \n줄바꿈",
  "- 하나\n  - 안쪽\n    1. 더 안쪽\n- 둘",
  "3. 셋\n4. 넷",
  "> 인용\n>\n> > 겹친 인용",
  "```js\nconst a = '<b>';\n```",
  "    들여쓴 코드",
  "---",
  "| 표 | 나 |\n|---|---|\n\n~~취소~~ [상대](/admin) ![그림](https://evil.example/a.png)",
  "[배지 ![그림](https://evil.example/a.png)][1]\n\n[1]: https://example.com/ref",
].join("\n\n");

/** 모든 요소의 태그, 속성, 글자와 눈에 보이는 모양 */
const look = (container: Locator) =>
  container.evaluate((root) => ({
    html: root.innerHTML,
    styles: [root, ...root.querySelectorAll("*")].map((element) => {
      const style = getComputedStyle(element);
      return [
        ...["fontSize", "fontWeight", "fontFamily", "lineHeight", "color", "backgroundColor"],
        ...["textDecorationLine", "listStyleType", "paddingLeft", "rowGap", "whiteSpace"],
        ...["overflowWrap", "letterSpacing"],
      ].map((key) => `${element.tagName} ${key}: ${style[key as "color"]}`);
    }),
  }));

/** 이슈 #7에서 넘어온 D-10: 저장하기 전에 본 것과 상세가 같다. */
test("미리보기와 상세가 같게 보인다", async ({ page }, testInfo) => {
  const name = `미리보기 ${testInfo.project.name}`;
  await page.goto("/programs/new");
  await page.getByRole("radio", { name: "로컬 프로그램" }).check();
  await page.getByLabel("이름").fill(name);
  await page.getByLabel("한 줄 소개").fill("미리보기 확인");
  await page.getByLabel("상태").selectOption({ label: "운영 중" });
  const fields = [
    ["상세 소개", "소개"],
    ["사용법", "사용법"],
    ["설치와 실행 방법", "설치와 실행 방법"],
  ] as const;
  const previews: Awaited<ReturnType<typeof look>>[] = [];
  for (const [field] of fields) {
    await page.getByRole("textbox", { name: field }).fill(`${markdown}\n\n${field}`);
    await page.getByRole("button", { name: `${field} 미리보기` }).click();
    const preview = page.getByRole("region", { name: `${field} 미리보기 결과` });
    await expect(preview.getByRole("heading", { level: 3 })).toHaveText("제목 1");
    previews.push(await look(preview.locator("> div")));
  }
  await page.getByRole("button", { name: "프로그램 등록" }).click();
  await expect(heading(page, name)).toBeVisible();
  for (const [index, [, title]] of fields.entries()) {
    const panel = page.getByRole("region", { name: title, exact: true });
    expect(await look(panel.locator("> div"))).toEqual(previews[index]);
  }
  await page.request.delete(new URL(page.url()).pathname.replace(/^/, "/api"), { headers });
});

/** 이슈 #12 완료 조건 4와 UX 스펙 12장 7번: 각 값의 최대 길이 */
test("가장 긴 값에도 가로 스크롤이 없다", async ({ page }, testInfo) => {
  test.slow();
  const long = "W".repeat(300);
  const name = "W".repeat(100);
  const text = [
    `# ${long}`,
    `[${long}](https://example.com/${long}) **${long}** \`${long}\``,
    `${"> ".repeat(8)}${long}`,
    Array.from({ length: 8 }, (_, depth) => `${"  ".repeat(depth)}- ${long}`).join("\n"),
    "```\n" + long + "\n```",
    `| ${long} |`,
  ].join("\n\n");
  const common = {
    name,
    summary: "W".repeat(120),
    visibility: "public",
    description: text,
    usage_guide: text,
    features: [long.slice(0, 200)],
    tags: ["W", "Q"].map((letter) => letter.repeat(30)),
    tech_stack: ["W", "Q"].map((letter) => letter.repeat(50)),
    version: "W".repeat(50),
    supported_os: ["windows", "macos", "linux", "android", "ios"],
    github_url: "https://github.com/example/tool",
  };
  const longUrl = `https://${"w".repeat(63)}.${"w".repeat(63)}.example.com/${"a".repeat(1000)}`;
  const run = testInfo.project.name;
  const ids = [
    await create(page.request, { ...common, type: "website", website_url: longUrl, github_url: `${common.github_url}-w${run}` }),
    await create(page.request, { ...common, type: "local", download_url: longUrl, install_guide: text, github_url: `${common.github_url}-l${run}` }),
    await create(page.request, {
      ...common,
      type: "app",
      store_urls: { google_play: longUrl, app_store: longUrl, other: longUrl },
      github_url: `${common.github_url}-a${run}`,
    }),
  ];
  for (const id of ids.slice(1)) {
    await upload(page.request, id, "installer", `${"W".repeat(251)}.zip`, zip(10));
    await upload(page.request, id, "installer", `${"가".repeat(80)}.zip`, zip(10));
  }
  await upload(page.request, ids[1]!, "screenshot", "s.png", png);

  const widths = run === "360px" ? [320, 360] : [767, 768, 1079, 1080, 1280];
  for (const id of ids) {
    for (const width of widths) {
      await page.setViewportSize({ width, height: 740 });
      await page.goto(`/programs/${id}`);
      await expect(heading(page, name)).toBeVisible();
      const problems = await page.evaluate(() => {
        const main = document.querySelector("main")!;
        const room = document.documentElement.clientWidth;
        const found: string[] = [];
        if (document.documentElement.scrollWidth > room) found.push("가로 스크롤");
        for (const element of main.querySelectorAll("*")) {
          const box = element.getBoundingClientRect();
          const inCode = element.closest("pre") && element.tagName !== "PRE";
          if (!inCode && !element.closest(".sr-only") && box.right > room + 0.5) {
            found.push(`넘침 ${element.tagName} ${Math.round(box.right)}`);
          }
        }
        // 글 속의 링크와 스크린샷 말고는 손가락으로 누를 수 있는 크기다.
        for (const element of main.querySelectorAll("button, a[class*=min-h]")) {
          const box = element.getBoundingClientRect();
          if (box.height < 44) found.push(`작음 ${element.textContent} ${box.height}`);
        }
        return found;
      });
      expect(problems, `${width}px`).toEqual([]);
      if (width <= 360) {
        const panel = (await page.getByRole("region", { name: "프로그램 정보" }).boundingBox())!;
        expect(panel.width).toBeGreaterThan(width - 40);
      }
    }
    await page.request.delete(`/api/programs/${id}`, { headers });
  }
});
