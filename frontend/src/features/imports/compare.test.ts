import { describe, expect, it } from "vitest";

import { program } from "../../test-utils";
import type { Program } from "../programs/program";
import {
  changesOf,
  compareDraft,
  type CompareKey,
  type FinishedJob,
  findTypeBlock,
  isApplied,
  keepSelectable,
  type ReadmeSource,
} from "./compare";
import { draftKeys } from "./fill";
import type { ImportDraft } from "./import-job";

const URL_A = "https://github.com/example/mytool";
const saved: Program = { ...program, github_url: URL_A };
/** 저장된 값과 똑같은 초안 */
const same: ImportDraft = {
  name: saved.name,
  type: saved.type,
  summary: saved.summary,
  description: null,
  features: saved.features,
  tech_stack: saved.tech_stack,
  install_guide: saved.install_guide,
  usage_guide: null,
  tags: saved.tags,
  version: saved.version,
  website_url: null,
};
const job = (draft: Partial<ImportDraft> = {}, github_url = URL_A): FinishedJob => ({
  id: "j",
  status: "succeeded",
  github_url,
  program_id: saved.id,
  is_private: false,
  error_code: null,
  message: null,
  retry_at: null,
  draft: { ...same, ...draft },
  created_at: "2026-12-26T01:00:00.000Z",
  finished_at: "2026-12-26T01:00:00.000Z",
});
const pick = (...keys: CompareKey[]) => new Set(keys);
const none = pick();

describe("비교할 항목", () => {
  it("같은 값은 빼고, 태그는 순서와 대소문자를 보지 않는다", () => {
    const base = { ...saved, tags: ["Photo", "정리"] };
    const same = job({ tags: ["정리", "photo"] }, "https://github.com/Example/MyTool");
    expect(compareDraft(base, same, none).rows).toEqual([]);
    expect(compareDraft(base, job({ tags: ["정리"] }), none).rows).toEqual(["tags"]);
  });

  it("달라진 항목을 양식의 순서로 준다", () => {
    const changed = job(
      { version: "2.0", description: "새 소개", name: "new", features: ["새 기능"] },
      "https://github.com/example/renamed",
    );
    expect(compareDraft(saved, changed, none).rows).toEqual([
      "name",
      "description",
      "features",
      "version",
      "github_url",
    ]);
  });

  it("비어 있는 초안은 비교하지 않고, 지금 값이 있을 때만 그대로 둔다고 알린다", () => {
    const empty = job({ version: null, tags: [], type: null, description: null });
    const { rows, untouched } = compareDraft(saved, empty, none);
    expect(rows).toEqual([]);
    expect(untouched).toEqual(["type", "tags", "version"]);
  });

  it("사용법은 모든 종류에서, 설치와 실행 방법은 로컬 프로그램에서만 비교한다", () => {
    const guides = job({ usage_guide: "새 사용법", install_guide: "새 설치" });
    expect(compareDraft(saved, guides, none).rows).toEqual(["install_guide", "usage_guide"]);
    const website = { ...saved, type: "website" as const, website_url: "https://example.com" };
    const app = { ...saved, type: "app" as const };
    for (const base of [website, app]) {
      expect(compareDraft(base, guides, none).rows).toEqual(["type", "usage_guide"]);
    }
    expect(compareDraft({ ...saved, usage_guide: "지금" }, job(), none).untouched).toEqual([
      "usage_guide",
    ]);
  });

  it("종류를 고르면 고른 종류를 기준으로 다시 정한다", () => {
    const website = job({
      type: "website",
      website_url: "https://example.com",
      install_guide: "새 설치",
    });
    expect(compareDraft(saved, website, none).rows).toEqual(["type", "install_guide"]);
    const after = compareDraft(saved, website, pick("type"));
    expect(after.rows).toEqual(["type", "website_url"]);
    expect(after.erased).toEqual(["supported_os", "install_guide"]);
    expect([...keepSelectable(saved, website, pick("type", "install_guide"))]).toEqual(["type"]);
    expect([...keepSelectable(saved, website, pick("website_url"))]).toEqual([]);
  });

  it("접속 주소가 없거나 설치 파일이 있으면 웹사이트로 바꿀 수 없다", () => {
    const noAddress = job({ type: "website" });
    expect(findTypeBlock(saved, noAddress)).toMatch(/^접속 주소가 없어/);
    expect([...keepSelectable(saved, noAddress, pick("type"))]).toEqual([]);
    const website = job({ type: "website", website_url: "https://example.com" });
    expect(findTypeBlock(saved, website)).toBeUndefined();
    const installer = { id: "f", kind: "installer" } as Program["installers"][number];
    const message = "이전 버전을 포함해 설치 파일을 먼저 삭제해 주세요.";
    expect(findTypeBlock({ ...saved, installers: [installer] }, website)).toBe(message);
    expect(findTypeBlock({ ...saved, previous_installer_count: 1 }, website)).toBe(message);
    expect(findTypeBlock(saved, job({ type: "app" }))).toBeUndefined();
  });
});

describe("README.md로 만든 초안", () => {
  const covered = draftKeys.filter((key) => key !== "version" && key !== "website_url");
  const readme = (draft: Partial<ImportDraft> = {}): ReadmeSource => ({
    id: "readme-1",
    draft: { ...same, version: null, ...draft },
    covered,
  });

  it("다루지 않는 버전, 접속 주소, GitHub 주소는 바꾸지도, 그대로 둔다고 알리지도 않는다", () => {
    const changed = readme({ summary: "새 소개", version: "9", website_url: "https://x.example" });
    for (const base of [saved, { ...saved, github_url: null }]) {
      const { rows, untouched } = compareDraft(base, changed, none);
      expect([rows, untouched]).toEqual([["summary"], []]);
      expect(changesOf(base, changed, rows)).toEqual({ summary: "새 소개" });
      expect(isApplied({ ...base, summary: "새 소개" }, changed, rows)).toBe(true);
    }
  });

  it("비어 있는 초안은 지우지 않는다", () => {
    const empty = readme({ summary: null, features: [], tags: [], install_guide: null });
    const { rows, untouched } = compareDraft(saved, empty, none);
    expect(rows).toEqual([]);
    expect(untouched).toEqual(["summary", "install_guide", "features", "tags"]);
  });

  it("종류를 바꿔 접속 주소가 지워지는 일은 막는다", () => {
    const website = { ...saved, type: "website" as const, website_url: "https://example.com" };
    expect(findTypeBlock(website, readme({ type: "local" }))).toMatch(/^접속 주소가 지워지므로/);
    expect(findTypeBlock(website, readme({ type: "website" }))).toBeUndefined();
    expect(findTypeBlock(website, readme({ type: null }))).toBeUndefined();
    expect(findTypeBlock(website, job({ type: "local" }))).toBeUndefined();
  });
});

describe("적용할 값", () => {
  it("고른 항목만 보낸다", () => {
    const changed = job({ version: "2.0", name: "new", tags: ["a", "b"] });
    expect(changesOf(saved, changed, ["version", "tags"])).toEqual({
      version: "2.0",
      tags: ["a", "b"],
    });
  });

  it("고른 값이 모두 들어갔을 때만 적용된 것으로 본다", () => {
    const changed = job({ version: "2.0", name: "new" });
    const latest = { ...saved, version: "2.0" };
    expect(isApplied(latest, changed, ["version"])).toBe(true);
    expect(isApplied(latest, changed, ["version", "name"])).toBe(false);
  });
});
