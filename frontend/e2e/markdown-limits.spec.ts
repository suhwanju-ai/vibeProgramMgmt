import { expect, type Page, test } from "@playwright/test";

import { readme, slowest, tooComplex } from "../src/components/markdown-samples";

const headers = { Origin: process.env.E2E_ORIGIN! };
const NOTICE = "서식이 너무 복잡해 입력한 글자 그대로 보여 줍니다.";

/** 상세를 열고 가장 오래 멈춘 시간(ms)을 잰다. 탭이 죽으면 실패한다. */
async function openDetail(page: Page, texts: object) {
  const created = await page.request.post("/api/programs", {
    headers,
    data: { name: "긴 글", summary: "멈춤", type: "local", status: "operating", ...texts },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/programs/${id}`);
  await expect(page.getByRole("heading", { level: 1, name: "긴 글" })).toBeVisible();
  // 다 그린 뒤에도 살아 있는지 두 번 더 그리게 해 본다.
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  await page.getByRole("region", { name: "프로그램 정보" }).scrollIntoViewIfNeeded();
  const pause = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const observer = new PerformanceObserver((list) =>
          resolve(Math.max(...list.getEntries().map(({ duration }) => duration))),
        );
        observer.observe({ type: "longtask", buffered: true });
        setTimeout(() => resolve(0), 200);
      }),
  );
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  await expect(page.getByRole("button", { name: "삭제" })).toBeEnabled();
  return { id, pause: Math.round(pause) };
}

const samples = [
  ...Object.entries(tooComplex).map(([name, text]) => ({ name, text, plain: true })),
  ...Object.entries(slowest).map(([name, text]) => ({ name, text, plain: false })),
];

/** 이슈 #12 리뷰: 10,000자 안의 글로 상세를 여는 사람의 탭이 죽거나 오래 멈추지 않는다. */
for (const { name, text, plain } of samples) {
  test(`복잡한 Markdown: ${name}`, async ({ page }, testInfo) => {
    let crashed = false;
    page.on("crash", () => (crashed = true));

    const one = await openDetail(page, { description: text });
    await expect(page.getByText(NOTICE)).toHaveCount(plain ? 1 : 0);
    const three = await openDetail(page, {
      description: text,
      install_guide: text,
      usage_guide: text,
    });

    expect(crashed).toBe(false);
    testInfo.annotations.push({ type: "멈춤", description: `${one.pause} / ${three.pause}ms` });
    if (process.env.E2E_TIMINGS) console.log(`${name}: ${one.pause}ms, 셋 ${three.pause}ms`);
    // 개발 PC의 측정값보다 느린 기계를 생각해 넉넉히 둔다.
    expect(one.pause).toBeLessThan(2_000);
    expect(three.pause).toBeLessThan(5_000);

    for (const { id } of [one, three]) await page.request.delete(`/api/programs/${id}`, { headers });
  });
}

test("평범한 README는 그대로 그린다", async ({ page }) => {
  const { id } = await openDetail(page, { description: readme });
  const about = page.getByRole("region", { name: "소개" });
  await expect(page.getByText(NOTICE)).toHaveCount(0);
  await expect(about.locator("ul ul ul ul ul")).toHaveText("5단 기울임");
  await expect(about.locator("hr")).toHaveCount(3);
  await page.request.delete(`/api/programs/${id}`, { headers });
});
