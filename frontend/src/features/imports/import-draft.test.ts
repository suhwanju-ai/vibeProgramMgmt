import { describe, expect, it } from "vitest";

import { type ProgramFormValues, toFormValues } from "../programs/program-form";
import { dropEdited, planFill } from "./fill";
import { describeRetryAt, type ImportDraft } from "./import-job";

const draft: ImportDraft = {
  name: "mytool",
  type: "local",
  summary: "사진 정리 도구",
  description: "소개",
  features: ["정리", "복사"],
  tech_stack: ["Python"],
  install_guide: "실행합니다.",
  tags: ["사진"],
  version: "1.2.0",
  website_url: "https://example.com",
};
const nothing: ImportDraft = {
  name: "other",
  type: null,
  summary: null,
  description: null,
  features: [],
  tech_stack: [],
  install_guide: null,
  tags: [],
  version: null,
  website_url: null,
};
const values = (overrides: Partial<ProgramFormValues> = {}) => ({
  ...toFormValues(),
  ...overrides,
});

describe("planFill", () => {
  it("빈 항목만 채우고, 가려진 항목은 담아 두되 채운 항목에 넣지 않는다", () => {
    const { changes, auto, report } = planFill(values({ version: "9" }), draft, {}, undefined);

    expect(changes).toEqual({
      name: "mytool",
      type: "local",
      summary: "사진 정리 도구",
      description: "소개",
      features: "정리\n복사",
      tech_stack: ["Python"],
      install_guide: "실행합니다.",
      tags: ["사진"],
      website_url: "https://example.com",
    });
    expect(auto).not.toHaveProperty("version");
    expect(auto).toHaveProperty("website_url");
    expect(report).toEqual({
      filled: [
        "type",
        "name",
        "summary",
        "install_guide",
        "description",
        "features",
        "tags",
        "tech_stack",
      ],
      kept: ["version"],
      empty: [],
      undecided: ["status", "visibility"],
    });
  });

  it("고른 종류와 추가를 누르지 않은 글은 입력한 것으로 본다", () => {
    const { changes, report } = planFill(
      values({ type: "website", tags_draft: "쓰던 글" }),
      draft,
      {},
      undefined,
    );

    expect(changes).not.toHaveProperty("type");
    expect(changes).not.toHaveProperty("tags");
    expect(report.kept).toEqual(["type", "tags"]);
    expect(report.filled).toContain("website_url");
    expect(report.filled).not.toContain("install_guide");
  });

  it("초점이 있는 입력란은 비었어도 채우지 않는다", () => {
    const { changes, report } = planFill(values(), draft, {}, "summary");

    expect(changes).not.toHaveProperty("summary");
    expect(report.kept).toEqual(["summary"]);
  });

  it("다시 정리하면 손대지 않은 항목만 바꾸거나 비운다", () => {
    const first = planFill(values(), draft, {}, undefined);
    const filled = values({ ...first.changes, summary: "내가 고친 소개" });
    const auto = dropEdited(first.auto, filled);
    expect(auto).not.toHaveProperty("summary");

    const { changes, auto: next, report } = planFill(filled, nothing, auto, undefined);

    expect(changes).toMatchObject({ name: "other", type: "", version: "", tags: [], features: "" });
    expect(changes).not.toHaveProperty("summary");
    expect(Object.keys(next)).toEqual(["name"]);
    expect(report).toEqual({
      filled: ["name"],
      kept: ["summary"],
      empty: ["description", "features", "tags", "tech_stack", "version"],
      undecided: ["status", "visibility", "type"],
    });
  });

  it("고치지 않았으면 표시를 그대로 둔다", () => {
    const { changes, auto } = planFill(values(), draft, {}, undefined);
    expect(dropEdited(auto, values({ ...changes, status: "operating" }))).toBe(auto);
    expect(dropEdited(auto, values({ ...changes, tags: [] }))).not.toHaveProperty("tags");
  });
});

describe("describeRetryAt", () => {
  const now = new Date("2026-12-26T06:00:00Z"); // 한국 시각 오후 3시

  it.each([
    ["2026-12-26T06:19:01Z", "오후 3시 20분부터 다시 할 수 있습니다."],
    ["2026-12-26T07:00:00Z", "오후 4시부터 다시 할 수 있습니다."],
    ["2026-12-26T16:05:00Z", "내일 오전 1시 5분부터 다시 할 수 있습니다."],
    ["2026-12-26T05:00:00Z", undefined],
    [null, undefined],
  ])("%s", (iso, expected) => {
    expect(describeRetryAt(iso, now)).toBe(expected);
  });
});
