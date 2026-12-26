import { countCharacters } from "../auth/fields";
import { itemRules } from "./program-form";
import {
  type ListScope,
  programStatuses,
  type ProgramStatus,
  programTypes,
  type ProgramType,
  visibilities,
  type Visibility,
} from "./program";

/** 목록의 조건 (UX 스펙 4.1). 주소 쿼리가 원본이고 이름은 API와 같다. */
export interface Conditions {
  q: string;
  type: ProgramType | "";
  status: ProgramStatus | "";
  /** 내 프로그램에서만 쓴다. */
  visibility: Visibility | "";
  category_id: string;
  tags: string[];
  sort: "updated" | "name";
  page: number;
}

export const noConditions: Conditions = {
  q: "",
  type: "",
  status: "",
  visibility: "",
  category_id: "",
  tags: [],
  sort: "updated",
  page: 1,
};

export const MAX_QUERY = 100;
const { count: maxTags, characters: maxTagLength } = itemRules.tags;

/** 서버와 같은 방법으로 다듬는다. */
export const cleanText = (value: string) => value.trim().normalize("NFC");

/** 서버가 태그에서 거절하는 보이지 않는 문자 (API 계약 3.3) */
const invisible =
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2800\u3164\ufe00-\ufe0f\uffa0\u{e0100}-\u{e01ef}]/u;

const isSameTag = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** 태그를 더한 목록이나 더하지 못하는 이유. 이미 있으면 그대로다. */
export function addTag(tags: string[], text: string): { tags: string[] } | { problem: string } {
  const tag = cleanText(text);
  if (!tag || tags.some((other) => isSameTag(other, tag))) return { tags };
  if (countCharacters(tag) > maxTagLength) {
    return { problem: `${maxTagLength}자까지 입력할 수 있습니다.` };
  }
  if (invisible.test(tag)) return { problem: "입력값이 올바르지 않습니다." };
  if (tags.length >= maxTags) return { problem: `태그는 ${maxTags}개까지 고를 수 있습니다.` };
  return { tags: [...tags, tag] };
}

const oneOf = <T extends string>(values: readonly T[], value: string | null): T | "" =>
  values.find((item) => item === value) ?? "";

/** 틀린 값과 이 목록에서 쓰지 않는 조건은 없는 것으로 본다. */
export function parseConditions(
  params: URLSearchParams,
  scope: ListScope = "all",
): Conditions {
  const q = cleanText(params.get("q") ?? "");
  const categoryId = params.get("category_id") ?? "";
  const page = params.get("page") ?? "";
  return {
    q: countCharacters(q) > MAX_QUERY ? "" : q,
    type: oneOf(programTypes, params.get("type")),
    status: oneOf(programStatuses, params.get("status")),
    visibility: scope === "mine" ? oneOf(visibilities, params.get("visibility")) : "",
    category_id: /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(categoryId)
      ? categoryId.toLowerCase() // API가 주는 ID와 글자 그대로 비교한다.
      : "",
    tags: params.getAll("tag").reduce<string[]>((tags, value) => {
      const result = addTag(tags, value);
      return "tags" in result ? result.tags : tags;
    }, []),
    sort: params.get("sort") === "name" ? "name" : "updated",
    page: /^[1-9]\d{0,8}$/.test(page) ? Number(page) : 1,
  };
}

/** 주소와 API가 함께 쓰는 쿼리. 기본값은 뺀다. 조건이 없으면 빈 글자다. */
export function toSearch(conditions: Partial<Conditions>): string {
  const { q, type, status, visibility, category_id, tags, sort, page } = {
    ...noConditions,
    ...conditions,
  };
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (type) params.set("type", type);
  if (status) params.set("status", status);
  if (visibility) params.set("visibility", visibility);
  if (category_id) params.set("category_id", category_id);
  for (const tag of tags) params.append("tag", tag);
  if (sort !== "updated") params.set("sort", sort);
  if (page > 1) params.set("page", String(page));
  return params.size > 0 ? `?${params}` : "";
}

const listPaths: Record<ListScope, string> = { all: "/", mine: "/my/programs" };

export const programsPath = (conditions: Partial<Conditions>, scope: ListScope = "all") =>
  `${listPaths[scope]}${toSearch(conditions)}`;
