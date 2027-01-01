import { expect, type Page, test } from "@playwright/test";

const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/** 이슈 #7, #8: 등록 → 공개 범위를 포함한 수정 → 삭제 */
test("프로그램을 등록하고, 고치고, 지운다", async ({ page }, testInfo) => {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) problems.push(message.text());
  });
  const name = `시험 도구 ${testInfo.project.name}`;

  await page.goto("/");
  // 등록한 프로그램이 없으면 빈 목록에도 같은 링크가 있다.
  await page.getByRole("link", { name: "프로그램 등록" }).first().click();
  await expect(heading(page, "프로그램 등록")).toBeFocused();

  // 빈 양식은 첫 항목으로 초점을 옮긴다.
  await page.getByRole("button", { name: "프로그램 등록" }).click();
  await expect(page.getByRole("radio", { name: "웹사이트" })).toBeFocused();
  await expect(page.getByText("오류: 종류를 골라 주세요.")).toBeVisible();

  await page.getByRole("radio", { name: "로컬 프로그램" }).check();
  await page.getByLabel("이름").fill(name);
  await page.getByLabel("한 줄 소개").fill("사진을 날짜별로 정리하는 도구");
  await page.getByLabel("상태").selectOption({ label: "개발 중" });
  await expect(page.getByRole("radio", { name: "비공개" })).toBeChecked();
  await page.getByRole("radio", { name: "회원 공개" }).check();
  await page.getByRole("checkbox", { name: "Windows" }).check();
  await page.getByRole("textbox", { name: "설치와 실행 방법" }).fill("압축을 풀고 실행합니다.");
  await page.getByRole("textbox", { name: "태그" }).fill("사진");
  await page.getByRole("textbox", { name: "태그" }).press("Enter");
  await expect(page.getByRole("list", { name: "넣은 태그" })).toContainText("사진");
  await expectNoHorizontalScroll(page);
  await page.getByRole("button", { name: "프로그램 등록" }).click();

  await expect(heading(page, name)).toBeFocused();
  await expect(page.getByText("프로그램을 등록했습니다.")).toBeVisible();
  await expect(page.getByText("개발 중")).toBeVisible();
  await expect(page.getByText("회원 공개", { exact: true })).toBeVisible();
  await expectNoHorizontalScroll(page);
  const detailUrl = page.url();

  await page.getByRole("link", { name: "수정" }).click();
  await expect(heading(page, "프로그램 수정")).toBeFocused();
  await expect(page.getByLabel("한 줄 소개")).toHaveValue("사진을 날짜별로 정리하는 도구");
  await expect(page.getByRole("checkbox", { name: "Windows" })).toBeChecked();
  await expect(page.getByRole("list", { name: "넣은 태그" })).toContainText("사진");
  await expect(page.getByRole("radio", { name: "회원 공개" })).toBeChecked();
  await page.getByLabel("한 줄 소개").fill("고친 소개");
  await page.getByLabel("상태").selectOption({ label: "운영 중" });
  await page.getByRole("radio", { name: "전체 공개" }).check();
  await page.getByRole("button", { name: "저장" }).click();

  await expect(heading(page, name)).toBeFocused();
  await expect(page.getByText("저장했습니다.")).toBeVisible();
  await page.reload();
  await expect(page.getByText("고친 소개")).toBeVisible();
  await expect(page.getByText("운영 중")).toBeVisible();
  await expect(page.getByText("전체 공개")).toBeVisible();

  const remove = page.getByRole("button", { name: "삭제" });
  await remove.click();
  const dialog = page.getByRole("dialog", { name: `${name} 프로그램을 삭제할까요?` });
  await expect(dialog.getByRole("button", { name: "취소" })).toBeFocused();
  await expectNoHorizontalScroll(page);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(remove).toBeFocused();

  await remove.click();
  await dialog.getByRole("button", { name: "프로그램 삭제" }).click();
  await expect(page.getByText(`${name} 프로그램을 삭제했습니다.`)).toBeVisible();
  await expect(page).toHaveURL("/my/programs");
  await expect(heading(page, "내 프로그램")).toBeFocused();

  await page.goto(detailUrl);
  await expect(heading(page, "페이지를 찾을 수 없습니다")).toBeVisible();
  expect(problems).toEqual([]);
});
