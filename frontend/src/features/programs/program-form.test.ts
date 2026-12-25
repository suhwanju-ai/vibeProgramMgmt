import { describe, expect, it } from "vitest";

import { program } from "../../test-utils";
import {
  addItems,
  affectedKeys,
  changesFor,
  compareEdits,
  findDroppedFields,
  inputFor,
  isAlreadySaved,
  parseGithubUrl,
  type ProgramFormValues,
  programResolver,
  rebaseValues,
  toFormValues,
} from "./program-form";

const values = (overrides: Partial<ProgramFormValues>): ProgramFormValues => ({
  ...toFormValues(program),
  ...overrides,
});

async function messages(overrides: Partial<ProgramFormValues>) {
  const { errors } = await programResolver(values(overrides), undefined, {
    fields: {},
    shouldUseNativeValidation: false,
  });
  return Object.fromEntries(
    Object.entries(errors).map(([key, error]) => [key, (error as { message?: string }).message]),
  );
}

describe("입력 검사", () => {
  const URL_MESSAGE = "http:// 또는 https://로 시작하는 주소를 입력해 주세요.";
  const website = (website_url: string) => messages({ type: "website", website_url });

  it.each(["https://example.com", "http://example.com/a?b=c", "HTTPS://예시.한국"])(
    "주소 %s를 받는다",
    async (url) => expect(await website(url)).toEqual({}),
  );

  it.each([
    "javascript:alert(1)",
    "data:text/html,x",
    "ftp://example.com",
    "example.com",
    "https:example.com",
    "https://",
    "https://user:pw@example.com",
    "https://exa mple.com",
    `https://example.com/${"a".repeat(2048)}`,
  ])("주소 %s를 거절한다", async (url) =>
    expect(await website(url)).toEqual({ website_url: URL_MESSAGE }),
  );

  it("웹사이트에만 접속 주소가 필요하다", async () => {
    expect(await website(" ")).toEqual({
      website_url: "웹사이트는 접속 주소가 필요합니다.",
    });
    expect(await messages({ type: "local" })).toEqual({});
  });

  it("가려진 항목은 검사하지 않는다", async () => {
    expect(await messages({ type: "app", download_url: "x", website_url: "x" })).toEqual({});
    expect(await messages({ type: "local", download_url: "x" })).toEqual({
      download_url: URL_MESSAGE,
    });
  });

  it("길이와 개수를 넘으면 알린다", async () => {
    expect(
      await messages({
        name: "가".repeat(101),
        summary: "가".repeat(121),
        description: "가".repeat(10_001),
        features: `하나\n\n${"가".repeat(201)}`,
        tags_draft: "가".repeat(31),
        tech_stack: Array.from({ length: 31 }, (_, index) => `t${index}`),
        version: "1".repeat(51),
      }),
    ).toEqual({
      name: "100자까지 입력할 수 있습니다.",
      summary: "120자까지 입력할 수 있습니다.",
      description: "10,000자까지 입력할 수 있습니다.",
      features: "3번째 줄은 200자까지 입력할 수 있습니다.",
      tags: "30자까지 입력할 수 있습니다.",
      tech_stack: "기술 스택은 30개까지 넣을 수 있습니다.",
      version: "50자까지 입력할 수 있습니다.",
    });
    expect(await messages({ features: "가\n".repeat(21) })).toEqual({
      features: "20개까지 입력할 수 있습니다.",
    });
  });

  it("GitHub 주소는 서버와 같은 규칙으로 읽는다", () => {
    expect(parseGithubUrl("https://www.github.com/owner/repo.git/")).toBe("owner/repo");
    expect(parseGithubUrl("https://github.com/owner/repo/tree/main")).toBe("owner/repo");
    for (const url of [
      "http://github.com/owner/repo",
      "https://github.com/owner",
      "https://github.com.evil.example/owner/repo",
      "https://github.com/-owner/repo",
      "https://user@github.com/owner/repo",
    ]) {
      expect(parseGithubUrl(url)).toBeUndefined();
    }
  });
});

describe("보낼 값", () => {
  it("종류에 맞는 항목만 다듬어 보낸다", () => {
    const input = inputFor(
      values({
        type: "app",
        name: "  앱  ",
        store_urls: { google_play: " https://play.example ", app_store: "", other: "" },
        features: " 하나 \n\n둘",
        tags_draft: "새것, 사진",
      }),
    );

    expect(input).toMatchObject({
      name: "앱",
      store_urls: { google_play: "https://play.example", app_store: null, other: null },
      features: ["하나", "둘"],
      tags: ["사진", "정리", "새것"],
    });
    expect(Object.keys(input)).not.toEqual(expect.arrayContaining(["install_guide"]));
    expect(input).not.toHaveProperty("website_url");
    expect(input).not.toHaveProperty("download_url");
  });

  it("수정은 바뀐 항목만 보낸다", () => {
    expect(changesFor(program, values({}))).toEqual({});
    expect(changesFor(program, values({ tags: ["정리", "사진"], name: " MyTool " }))).toEqual({});
    expect(changesFor(program, values({ version: "", summary: "새 소개" }))).toEqual({
      summary: "새 소개",
      version: null,
    });
  });

  it("이미 저장된 항목은 쉼표가 있어도 나누지 않고 같은 항목은 더하지 않는다", () => {
    expect(addItems(["a,b"], "React, react ,,b")).toEqual(["a,b", "React", "b"]);
  });

  it("종류를 바꿔 버려지는 값을 저장된 것과 아닌 것으로 나눈다", () => {
    const changed = values({ type: "website", download_url: "https://new.example" });
    expect(findDroppedFields(program, changed)).toEqual({
      erased: ["supported_os", "install_guide"],
      unsaved: ["download_url"],
    });
  });
});

describe("동시 수정", () => {
  const latest = { ...program, version: "1.3.0", summary: "남이 고친 소개", updated_at: "x" };

  it("겹친 항목을 표시하고, 유지하면 내가 고친 것만 남긴다", () => {
    const mine = values({ summary: "내 소개", tags_draft: "쓰는 중" });

    expect(compareEdits(program, latest, mine)).toEqual([
      { key: "summary", overlaps: true },
      { key: "version", overlaps: false },
    ]);
    expect(rebaseValues(program, latest, mine)).toMatchObject({
      summary: "내 소개",
      version: "1.3.0",
      tags_draft: "쓰는 중",
    });
  });

  it("종류를 바꾼 저장의 결과를 모르면 되돌릴 때 서버가 지웠을 값도 함께 되살린다", () => {
    const website = values({ type: "website", website_url: "https://example.com" });
    const unsettled = affectedKeys(program, website, changesFor(program, website));
    const stored = {
      ...program,
      type: "website" as const,
      website_url: "https://example.com",
      supported_os: [],
      install_guide: "",
    };

    expect(changesFor(program, values({}), unsettled)).toEqual({
      type: "local",
      supported_os: ["windows", "macos"],
      install_guide: "압축을 풀고 실행합니다.",
    });
    expect(rebaseValues(program, stored, values({}), unsettled)).toMatchObject({
      type: "local",
      supported_os: ["windows", "macos"],
      install_guide: "압축을 풀고 실행합니다.",
    });
  });

  it("서버가 표기를 바꿔 저장했어도 이미 저장된 것으로 본다", () => {
    const stored = {
      ...program,
      tags: ["React"],
      github_url: "https://github.com/owner/repo",
    };
    const mine = { tags: ["react"], github_url: "https://github.com/owner/repo/tree/main" };

    expect(isAlreadySaved(stored, values(mine))).toBe(true);
    expect(isAlreadySaved(stored, values({ ...mine, version: "2" }))).toBe(false);
  });
});
