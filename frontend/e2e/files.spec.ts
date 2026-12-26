import { expect, type Page, test } from "@playwright/test";

const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
/** 빈 ZIP의 끝에 붙는 내용으로 크기를 맞춘다. */
const zip = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), Buffer.alloc(300 * 1024)]);
const image = (name: string) => ({ name, mimeType: "image/png", buffer: png });
const archive = (name: string) => ({ name, mimeType: "application/zip", buffer: zip });

async function pick(page: Page, button: string, files: ReturnType<typeof image>[]) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: button }).press("Enter");
  await (await chooser).setFiles(button.startsWith("아이콘") ? files[0]! : files);
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/** 이슈 #10: 등록하며 올리기 → 수정 화면에서 올리기, 다시 시도, 삭제 → 용량 */
test("파일을 올리고 지운다", async ({ page }, testInfo) => {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) problems.push(message.text());
  });
  const name = `파일 시험 ${testInfo.project.name}`;
  const longName = `${"긴이름".repeat(30)}.zip`;

  await page.goto("/programs/new");
  await page.getByRole("radio", { name: "로컬 프로그램" }).check();
  await page.getByLabel("이름").fill(name);
  await page.getByLabel("한 줄 소개").fill("파일을 올리는 프로그램");
  await page.getByLabel("상태").selectOption({ label: "운영 중" });
  await pick(page, "아이콘 고르기", [image("icon.png")]);
  await pick(page, "설치 파일 추가", [archive(longName), archive("그림.txt")]);
  await expect(page.getByText("오류: 올릴 수 없는 파일 형식입니다.")).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.getByRole("button", { name: "프로그램 등록" }).click();

  await expect(heading(page, name)).toBeFocused();
  await expect(page.getByText("프로그램을 등록하고 파일 2개를 올렸습니다.")).toBeVisible();

  await page.getByRole("link", { name: "수정" }).click();
  await expect(heading(page, "프로그램 수정")).toBeFocused();
  await page.getByRole("link", { name: "파일 관리로 이동" }).click();
  await expect(page.getByRole("heading", { name: "파일", exact: true })).toBeFocused();
  await expect(page.getByText(longName)).toBeVisible();
  await expect(page.getByText(/^300KB · /)).toBeVisible();
  await expect(page.getByText(/ \/ 2GB 사용$/)).toHaveText(/^300\.\dKB/);
  const icon = page.getByRole("listitem").filter({ hasText: "아이콘" }).locator("img");
  await expect
    .poll(() => icon.evaluate((element: HTMLImageElement) => element.naturalWidth))
    .toBeGreaterThan(0);
  await expectNoHorizontalScroll(page);

  // 연결이 끊기면 멈추고, 다시 시도하면 이어서 올린다.
  const uploads = "**/api/programs/*/files?*";
  await page.route(uploads, (route) => route.abort());
  await pick(page, "스크린샷 추가", [image("1.png"), image("2.png")]);
  await expect(page.getByText(/^오류: 올리지 못했습니다\./)).toBeVisible();
  await expect(page.getByText("올리지 않았습니다.", { exact: true })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.unroute(uploads);
  await page.getByRole("button", { name: "1.png 다시 시도" }).click();
  await expect(page.getByText("스크린샷 1", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "2.png 다시 시도" }).click();
  await expect(page.getByText("스크린샷 2", { exact: true })).toBeVisible();

  // 파일을 바꿔도 저장은 충돌하지 않는다.
  await page.getByLabel("한 줄 소개").fill("고친 소개");
  await page.getByRole("button", { name: "저장" }).click();
  await expect(page.getByText("저장했습니다.")).toBeVisible();
  await page.getByRole("link", { name: "수정" }).click();

  const remove = page.getByRole("button", { name: `${longName} 삭제` });
  await remove.click();
  const dialog = page.getByRole("dialog", { name: `${longName} 파일을 삭제할까요?` });
  await expect(dialog.getByRole("button", { name: "취소" })).toBeFocused();
  await expectNoHorizontalScroll(page);
  await page.keyboard.press("Escape");
  await expect(remove).toBeFocused();
  await remove.click();
  await dialog.getByRole("button", { name: "파일 삭제" }).click();
  await expect(page.getByText("파일을 삭제했습니다.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "설치 파일" })).toBeFocused();
  await expect(remove).toBeHidden();
  await expect(page.getByText(/ \/ 2GB 사용$/)).toHaveText(/^\dKB|^0\.\dKB/);

  // 같은 데이터베이스를 쓰는 다음 시험의 용량에 남지 않게 지운다.
  await page.getByRole("link", { name: "취소" }).click();
  await page.getByRole("button", { name: "삭제" }).click();
  await expect(page.getByText("이미지 3장도 함께 지워집니다.")).toBeVisible();
  await page.getByRole("button", { name: "프로그램 삭제" }).click();
  await expect(page.getByText(`${name} 프로그램을 삭제했습니다.`)).toBeVisible();
  expect(problems).toEqual([]);
});

/** 이슈 #10: 느린 연결에서 올리기를 취소하면 서버에 남지 않고, 다시 시도하면 하나만 저장된다. */
test("등록하며 올리던 파일을 취소하고 수정 화면에서 다시 올린다", async ({ page }, testInfo) => {
  const name = `취소 시험 ${testInfo.project.name}`;
  const slow = { ...archive("slow.zip"), buffer: Buffer.concat([zip, zip, zip, zip]) };
  const network = await page.context().newCDPSession(page);
  await network.send("Network.enable");
  const limitUpload = (bytesPerSecond: number) =>
    network.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: bytesPerSecond,
    });
  const installers = async () => {
    const response = await page.request.get(`/api${programPath}`);
    const program = (await response.json()) as { installers: { original_name: string }[] };
    return program.installers.map((file) => file.original_name);
  };

  await page.goto("/programs/new");
  await page.getByRole("radio", { name: "로컬 프로그램" }).check();
  await page.getByLabel("이름").fill(name);
  await page.getByLabel("한 줄 소개").fill("올리기를 취소하는 프로그램");
  await page.getByLabel("상태").selectOption({ label: "운영 중" });
  await pick(page, "설치 파일 추가", [slow, archive("next.zip")]);
  await limitUpload(200 * 1024);
  await page.getByRole("button", { name: "프로그램 등록" }).click();

  await expect(heading(page, "프로그램을 등록했습니다")).toBeFocused();
  await expect(page.getByText(/^[1-9]\d?% · .+ \/ 1\.2MB$/)).toBeVisible();
  await expect(page.getByText("기다리는 중", { exact: true })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.getByRole("button", { name: "slow.zip 취소" }).click();
  await limitUpload(-1);

  // 취소한 파일만 빠지고 다음 파일은 올라간다. 양식을 다시 보여 주지 않는다.
  await expect(
    page.getByText("파일 1개를 올리지 못했습니다. 프로그램은 등록되었습니다."),
  ).toBeVisible();
  await expect(page.getByText("올리지 않았습니다.", { exact: true })).toBeVisible();
  const editLink = page.getByRole("link", { name: "수정 화면으로" });
  const programPath = (await editLink.getAttribute("href"))!.replace(/\/edit$/, "");
  expect(await installers()).toEqual(["next.zip"]);

  await editLink.click();
  await pick(page, "설치 파일 추가", [slow]);
  await expect(page.getByRole("button", { name: "slow.zip 삭제" })).toBeVisible();
  expect(await installers()).toEqual(["next.zip", "slow.zip"]);

  await page.request.delete(`/api${programPath}`, {
    headers: { Origin: process.env.E2E_ORIGIN! },
  });
});
