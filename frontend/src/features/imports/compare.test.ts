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
} from "./compare";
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
    expect(findTypeBlock({ ...saved, installers: [installer] }, website)).toBe(
      "설치 파일을 먼저 삭제해 주세요.",
    );
    expect(findTypeBlock(saved, job({ type: "app" }))).toBeUndefined();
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
