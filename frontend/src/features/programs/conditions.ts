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

/** 확인할 일이 있는 프로그램만 보는 조건 (6단계 API 계약 7.2) */
export type Attention = "site_down" | "repository_changed" | "site_blocked";

/** 목록마다 받는 값. 고칠 수 없는 프로그램이 섞이는 `/`에는 없다. */
const attentionsOf: Record<ListScope, readonly Attention[]> = {
  all: [],
  mine: ["site_down", "repository_changed"],
  admin: ["site_down", "site_blocked"],
};

export const attentionNames: Record<Attention, string> = {
  site_down: "접속 장애",
  repository_changed: "저장소 변경됨",
  site_blocked: "점검 허용 대기",
};

/** 목록의 조건 (UX 스펙 4.1). 주소 쿼리가 원본이고 이름은 API와 같다. */
export interface Conditions {
  q: string;
  type: ProgramType | "";
  status: ProgramStatus | "";
  /** 내 프로그램에서만 쓴다. */
  visibility: Visibility | "";
  category_id: string;
  /** 프로그램 관리에서만 쓴다. */
  owner_id: string;
  /** 고르는 상자는 없고 요약의 링크로 연다. */
  attention: Attention | "";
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
  owner_id: "",
  attention: "",
  tags: [],
  sort: "updated",
  page: 1,
};

export const MAX_QUERY = 100;
const { count: maxTags, characters: maxTagLength } = itemRules.tags;

/** 서버와 같은 방법으로 다듬는다. */
export const cleanText = (value: string) => value.trim().normalize("NFC");

/** 서버가 태그에서 거절하는 보이지 않는 문자 (API 계약 3.3) */
export const invisible =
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

export const oneOf = <T extends string>(values: readonly T[], value: string | null): T | "" =>
  values.find((item) => item === value) ?? "";

/** 지나치게 긴 검색어는 보내지 않는다. */
export function parseQuery(params: URLSearchParams): string {
  const q = cleanText(params.get("q") ?? "");
  return countCharacters(q) > MAX_QUERY ? "" : q;
}

export function parsePage(params: URLSearchParams): number {
  const page = params.get("page") ?? "";
  return /^[1-9]\d{0,8}$/.test(page) ? Number(page) : 1;
}

/** API가 주는 ID와 글자 그대로 비교하므로 소문자로 맞춘다. */
export function parseId(value: string | null): string {
  return value !== null && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
    ? value.toLowerCase()
    : "";
}

/** 틀린 값과 이 목록에서 쓰지 않는 조건은 없는 것으로 본다. */
export function parseConditions(
  params: URLSearchParams,
  scope: ListScope = "all",
): Conditions {
  return {
    q: parseQuery(params),
    type: oneOf(programTypes, params.get("type")),
    status: oneOf(programStatuses, params.get("status")),
    visibility: scope === "mine" ? oneOf(visibilities, params.get("visibility")) : "",
    category_id: parseId(params.get("category_id")),
    owner_id: scope === "admin" ? parseId(params.get("owner_id")) : "",
    attention: oneOf(attentionsOf[scope], params.get("attention")),
    tags: params.getAll("tag").reduce<string[]>((tags, value) => {
      const result = addTag(tags, value);
      return "tags" in result ? result.tags : tags;
    }, []),
    sort: params.get("sort") === "name" ? "name" : "updated",
    page: parsePage(params),
  };
}

/** 주소와 API가 함께 쓰는 쿼리. 기본값은 뺀다. 조건이 없으면 빈 글자다. */
export function toSearch(conditions: Partial<Conditions>): string {
  const { q, type, status, visibility, category_id, owner_id, attention, tags, sort, page } = {
    ...noConditions,
    ...conditions,
  };
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (type) params.set("type", type);
  if (status) params.set("status", status);
  if (visibility) params.set("visibility", visibility);
  if (category_id) params.set("category_id", category_id);
  if (owner_id) params.set("owner_id", owner_id);
  if (attention) params.set("attention", attention);
  for (const tag of tags) params.append("tag", tag);
  if (sort !== "updated") params.set("sort", sort);
  if (page > 1) params.set("page", String(page));
  return params.size > 0 ? `?${params}` : "";
}

const listPaths: Record<ListScope, string> = {
  all: "/",
  mine: "/my/programs",
  admin: "/admin/programs",
};

export const programsPath = (conditions: Partial<Conditions>, scope: ListScope = "all") =>
  `${listPaths[scope]}${toSearch(conditions)}`;
