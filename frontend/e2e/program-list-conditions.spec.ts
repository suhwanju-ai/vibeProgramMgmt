import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

const password = process.env.E2E_PASSWORD!;
const adminEmail = process.env.E2E_ADMIN_EMAIL!;
// server.py가 만든다.
const otherEmail = "e2e-list-other@example.com";
const suspendedEmail = "e2e-list-suspended@example.com";
const extraHTTPHeaders = { Origin: process.env.E2E_ORIGIN! };

const cards = (page: Page) => page.getByRole("main").getByRole("heading", { level: 2 });
const result = (page: Page) => page.getByRole("status").filter({ hasText: /./ });

async function create(request: APIRequestContext, data: Record<string, unknown>) {
  const response = await request.post("/api/programs", {
    headers: extraHTTPHeaders,
    data: { type: "local", summary: "목록 조건", status: "operating", ...data },
  });
  expect(response.status()).toBe(201);
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/** 화면이 보낸 목록 요청의 쿼리. 이름과 값이 있는 그대로다. */
/** 목록 조회의 조건. 화면 위의 종류별 개수(`size=1`)는 목록의 조건과 상관없어 뺀다. */
function recordQueries(page: Page) {
  const queries: [string, string][][] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname !== "/api/programs" || url.searchParams.get("size") === "1") return;
    queries.push([...url.searchParams]);
  });
  return queries;
}

/** 이슈 #11: 권한이 섞인 목록에서 사람마다 볼 수 있는 카드와 개수만 나온다. */
test("사람마다 볼 수 있는 카드와 개수만 나온다", async ({ page, browser }, testInfo) => {
  test.slow();
  const { baseURL, viewport } = testInfo.project.use;
  const newContext = () =>
    browser.newContext({
      baseURL,
      viewport,
      extraHTTPHeaders,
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
  const users = await contexts.admin.request.get(`/api/admin/users?q=${suspendedEmail}`);
  const { items } = (await users.json()) as { items: { id: string; email: string }[] };
  const suspendedId = items.find(({ email }) => email === suspendedEmail)!.id;
  const setStatus = async (status: string) => {
    const response = await contexts.admin.request.patch(`/api/admin/users/${suspendedId}`, {
      data: { status },
    });
    expect(response.ok()).toBe(true);
  };
  await logIn("other", otherEmail);
  await logIn("suspended", suspendedEmail);

  const run = `권한${testInfo.project.name}${Date.now()}`;
  const owners = { 소유자: page.request, 남: contexts.other.request, 정지: contexts.suspended.request };
  for (const [owner, request] of Object.entries(owners)) {
    for (const visibility of ["public", "members", "private"]) {
      await create(request, { name: `${run} ${owner} ${visibility}`, visibility, tags: [run] });
    }
  }
  const ownerCards = ["소유자 public", "소유자 members", "소유자 private"];
  const otherCards = ["남 public", "남 members", "남 private"];
  const suspendedCards = ["정지 public", "정지 members", "정지 private"];

  await setStatus("suspended");
  try {
    const viewers: [string, Page, string[]][] = [
      ["방문자", await contexts.visitor.newPage(), ["소유자 public", "남 public"]],
      ["정지된 회원", await contexts.suspended.newPage(), ["소유자 public", "남 public"]],
      ["소유자", page, [...ownerCards, "남 public", "남 members"]],
      ["다른 회원", await contexts.other.newPage(), [...otherCards, "소유자 public", "소유자 members"]],
      ["관리자", await contexts.admin.newPage(), [...ownerCards, ...otherCards, ...suspendedCards]],
    ];
    for (const [who, target, expected] of viewers) {
      await test.step(who, async () => {
        const names = expected.map((name) => `${run} ${name}`).sort();
        for (const search of [`q=${run}`, `tag=${run}`, `q=${run}&tag=${run}&type=local&sort=name`]) {
          await target.goto(`/?${search}`);
          await expect(result(target)).toHaveText(`프로그램 ${expected.length}개`);
          expect((await cards(target).allTextContents()).sort()).toEqual(names);
        }
        // 볼 수 없는 이름으로 찾으면 없는 이름과 같다.
        for (const name of [...ownerCards, ...otherCards, ...suspendedCards]) {
          if (expected.includes(name)) continue;
          await target.goto(`/?q=${run} ${name}`);
          await expect(result(target)).toHaveText("조건에 맞는 프로그램이 없습니다.");
          await expect(cards(target)).toHaveCount(0);
        }
      });
    }
  } finally {
    // 다른 너비의 실행이 같은 계정을 쓴다.
    await setStatus("active");
  }
  await Promise.all(Object.values(contexts).map((context) => context.close()));
});

/** 이슈 #11: 실제 분류까지 모든 조건을 함께 쓰고, 뒤로 가기로 하나씩 되돌린다. */
test("모든 조건을 함께 쓰고 뒤로 간다", async ({ page }, testInfo) => {
  test.slow();
  const narrow = testInfo.project.use.viewport!.width < 768;
  const run = `조건${testInfo.project.name}${Date.now()}`;
  const response = await page.request.get("/api/categories");
  const { items: categories } = (await response.json()) as {
    items: { id: string; name: string }[];
  };
  const categoryId = (name: string) => categories.find((item) => item.name === name)!.id;
  const utility = categoryId("유틸리티");
  const work = categoryId("업무");

  const match = {
    name: `${run} 정답`,
    type: "app",
    status: "stopped",
    category_id: utility,
    tags: ["사진", "C++ & 50%"],
  };
  await create(page.request, match);
  // 이름이 아니라 한 줄 소개로 찾히는 것
  await create(page.request, { ...match, name: "소개로 찾기", summary: `${run} 소개` });
  // 조건을 하나씩만 어긴다. 조건 하나라도 빠지면 결과에 섞인다.
  await create(page.request, { ...match, name: "검색어가 다름" });
  await create(page.request, { ...match, name: `${run} 종류`, type: "local" });
  await create(page.request, { ...match, name: `${run} 상태`, status: "operating" });
  await create(page.request, { ...match, name: `${run} 분류`, category_id: work });
  await create(page.request, { ...match, name: `${run} 분류 없음`, category_id: null });
  await create(page.request, { ...match, name: `${run} 태그`, tags: ["사진"] });

  const queries = recordQueries(page);
  await page.goto("/");
  await expect(result(page)).toHaveText(/^프로그램 /);
  expect(queries.at(-1)).toEqual([]);

  await page.getByRole("searchbox").fill(run);
  await expect(result(page)).toHaveText("프로그램 7개");
  if (narrow) await page.getByRole("button", { name: "필터" }).click();
  const category = page.getByLabel("분류", { exact: true });
  // 카드의 별 버튼 이름에도 같은 말이 있다.
  const type = page.getByLabel("종류", { exact: true });
  const status = page.getByLabel("상태", { exact: true });
  await expect(category.getByRole("option")).toHaveText(["모든 분류", "유틸리티", "업무"]);

  const steps: [() => Promise<unknown>, [string, string][], number][] = [
    [() => category.selectOption({ label: "유틸리티" }), [["category_id", utility]], 5],
    [() => type.selectOption({ label: "앱" }), [["type", "app"]], 4],
    [() => status.selectOption({ label: "중단" }), [["status", "stopped"]], 3],
    [
      async () => {
        await page.getByRole("textbox", { name: "태그" }).fill("c++ & 50%");
        await page.getByRole("button", { name: "태그 추가" }).click();
      },
      [["tag", "c++ & 50%"]],
      2,
    ],
    [() => page.getByLabel("정렬").selectOption({ label: "이름순" }), [["sort", "name"]], 2],
  ];
  const sorted = (query: [string, string][]) => query.map((pair) => pair.join("=")).sort();
  const expectedQueries: [string, string][][] = [[["q", run]]];
  for (const [act, added, count] of steps) {
    await act();
    const expected = [...expectedQueries.at(-1)!, ...added];
    expectedQueries.push(expected);
    // 고르지 않은 조건은 빈 값으로도 보내지 않고, 주소와 API의 쿼리가 같다.
    await expect.poll(() => sorted(queries.at(-1)!)).toEqual(sorted(expected));
    expect(sorted([...new URL(page.url()).searchParams])).toEqual(sorted(expected));
    await expect(result(page)).toHaveText(`프로그램 ${count}개`);
  }
  await expect(cards(page)).toHaveText(["소개로 찾기", match.name]);
  if (narrow) await expect(page.getByRole("button", { name: "필터 (4)" })).toBeVisible();
  await expectNoHorizontalScroll(page);

  await test.step("뒤로 갈 때마다 조건 하나가 되돌아오고, 앞으로 가면 다시 걸린다", async () => {
    const counts = [7, ...steps.map(([, , count]) => count)];
    for (let index = steps.length - 1; index >= 0; index--) {
      await page.goBack();
      expect(sorted([...new URL(page.url()).searchParams])).toEqual(
        sorted(expectedQueries[index]!),
      );
      await expect(result(page)).toHaveText(`프로그램 ${counts[index]!}개`);
    }
    await expect(page.getByLabel("정렬")).toHaveValue("updated");
    await expect(type).toHaveValue("");
    await expect(category).toHaveValue("");
    await expect(page.getByRole("list", { name: "적용한 조건" })).toHaveCount(0);
    await expect(page.getByRole("searchbox")).toHaveValue(run);
    await page.goForward();
    await expect(category).toHaveValue(utility);
    await expect(result(page)).toHaveText("프로그램 5개");
  });
});

/** 이슈 #11: 주소를 직접 고쳐도 서버에 틀린 값을 보내지 않는다. */
test("틀린 주소 값은 그 조건만 빼고 보낸다", async ({ page }, testInfo) => {
  const name = `주소${testInfo.project.name}${Date.now()}`;
  await create(page.request, { name });
  const queries = recordQueries(page);
  const statuses: number[] = [];
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === "/api/programs") statuses.push(response.status());
  });

  for (const wrong of [
    "type=abc",
    "type=",
    "status=public",
    "category_id=1",
    "category_id=",
    "sort=size",
    "page=0",
    "page=1.5",
    "tag=",
    `tag=${"가".repeat(31)}`,
    "tag=a%00b",
    "tag=%",
    "owner_id=abc",
    "size=1000",
  ]) {
    await test.step(wrong, async () => {
      queries.length = 0;
      await page.goto(`/?q=${name}&${wrong}`);
      if (wrong === "tag=%") {
        // 이스케이프가 틀린 것은 글자 그대로의 태그다.
        await expect(result(page)).toHaveText("조건에 맞는 프로그램이 없습니다.");
        return;
      }
      await expect(cards(page)).toHaveText([name]);
      expect(queries[0]).toEqual([["q", name]]);
    });
  }

  await test.step("없는 분류는 알 수 없음으로 보이고 지울 수 있다", async () => {
    await page.goto(`/?q=${name}&category_id=00000000-0000-7000-8000-000000000000`);
    await expect(result(page)).toHaveText("조건에 맞는 프로그램이 없습니다.");
    await page.getByRole("button", { name: "분류: 알 수 없음 조건 지우기" }).click();
    await expect(cards(page)).toHaveText([name]);
  });
  await test.step("마지막 쪽을 넘으면 첫 쪽으로 보낸다", async () => {
    await page.goto(`/?q=${name}&page=999999999`);
    await expect(result(page)).toHaveText("이 쪽에는 프로그램이 없습니다.");
    await page.getByRole("link", { name: "첫 쪽으로" }).click();
    await expect(cards(page)).toHaveText([name]);
  });
  expect(new Set(statuses)).toEqual(new Set([200]));
  await expectNoHorizontalScroll(page);
});
