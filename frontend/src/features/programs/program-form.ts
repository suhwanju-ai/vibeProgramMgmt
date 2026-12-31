import { zodResolver } from "@hookform/resolvers/zod";
import type { Resolver } from "react-hook-form";
import { z } from "zod";

import { maxCharacters } from "../auth/fields";
import {
  operatingSystems,
  type Program,
  type ProgramInput,
  programStatuses,
  programTypes,
  type ProgramType,
  type StoreUrls,
  visibilities,
} from "./program";

export type FieldKey = keyof ProgramInput;

/** 양식이 들고 있는 값. 다듬기 전의 글자 그대로다. */
export interface ProgramFormValues {
  type: ProgramInput["type"] | "";
  name: string;
  summary: string;
  status: ProgramInput["status"] | "";
  visibility: ProgramInput["visibility"];
  website_url: string;
  supported_os: ProgramInput["supported_os"];
  download_url: string;
  install_guide: string;
  store_urls: Record<keyof StoreUrls, string>;
  description: string;
  /** 한 줄에 하나 */
  features: string;
  usage_guide: string;
  /** 분류가 없으면 빈 글자 */
  category_id: string;
  tags: string[];
  /** 아직 `추가`를 누르지 않은 글 */
  tags_draft: string;
  tech_stack: string[];
  tech_stack_draft: string;
  version: string;
  github_url: string;
}

/** 화면에 보이는 순서와 이름 */
export const fieldLabels: Record<FieldKey, string> = {
  type: "종류",
  name: "이름",
  summary: "한 줄 소개",
  status: "상태",
  category_id: "분류",
  visibility: "공개 범위",
  website_url: "접속 주소",
  supported_os: "지원 OS",
  download_url: "다운로드 주소",
  install_guide: "설치와 실행 방법",
  store_urls: "스토어 주소",
  description: "상세 소개",
  features: "주요 기능",
  usage_guide: "사용법",
  tags: "태그",
  tech_stack: "기술 스택",
  version: "버전",
  github_url: "GitHub 주소",
};
const allFields = Object.keys(fieldLabels) as FieldKey[];

/** 일부 종류에만 있는 항목 (API 계약 3.3) */
const typesOfField: Partial<Record<FieldKey, ProgramType[]>> = {
  website_url: ["website"],
  supported_os: ["local", "app"],
  download_url: ["local"],
  install_guide: ["local"],
  store_urls: ["app"],
};

/** 이 종류에서 보이고 저장되는 항목. 화면에 보이는 순서다. */
export function fieldsOf(type: ProgramType | ""): FieldKey[] {
  return allFields.filter((key) => {
    const types = typesOfField[key];
    return !types || (type !== "" && types.includes(type));
  });
}

export const limits = {
  name: 100,
  summary: 120,
  markdown: 10_000,
  version: 50,
  url: 2048,
  featureCount: 20,
  feature: 200,
};

export const itemRules = {
  tags: { subject: "태그는", count: 10, characters: 30 },
  tech_stack: { subject: "기술 스택은", count: 30, characters: 50 },
};
type ItemRule = (typeof itemRules)[keyof typeof itemRules];

/** 저장할 때 글을 다듬는 방법. 서버도 앞뒤 공백을 없앤다. */
export const clean = (value: string) => value.trim().normalize("NFC");

/** 쉼표로 나눠 넣는다. 대소문자만 다른 것은 이미 있는 것으로 본다. */
export function addItems(items: string[], text: string): string[] {
  const result = [...items];
  for (const item of text.split(/[,\n]/).map(clean)) {
    const exists = result.some((other) => other.toLowerCase() === item.toLowerCase());
    if (item && !exists) result.push(item);
  }
  return result;
}

const tooLong = (value: string, limit: number) => !maxLength(limit).safeParse(value).success;
const maxLength = (limit: number) => z.string().check(maxCharacters(limit));

export function findItemsError(items: string[], rule: ItemRule): string | undefined {
  if (items.length > rule.count) return `${rule.subject} ${rule.count}개까지 넣을 수 있습니다.`;
  if (items.some((item) => tooLong(item, rule.characters))) {
    return `${rule.characters}자까지 입력할 수 있습니다.`;
  }
  return undefined;
}

function findFeaturesError(text: string): string | undefined {
  const lines = text.split("\n").map(clean);
  if (lines.filter(Boolean).length > limits.featureCount) {
    return `${limits.featureCount}개까지 입력할 수 있습니다.`;
  }
  const index = lines.findIndex((line) => tooLong(line, limits.feature));
  return index < 0
    ? undefined
    : `${index + 1}번째 줄은 ${limits.feature}자까지 입력할 수 있습니다.`;
}

export function toFormValues(program?: Program): ProgramFormValues {
  return {
    type: program?.type ?? "",
    name: program?.name ?? "",
    summary: program?.summary ?? "",
    status: program?.status ?? "",
    visibility: program?.visibility ?? "private",
    website_url: program?.website_url ?? "",
    supported_os: program?.supported_os ?? [],
    download_url: program?.download_url ?? "",
    install_guide: program?.install_guide ?? "",
    store_urls: {
      google_play: program?.store_urls.google_play ?? "",
      app_store: program?.store_urls.app_store ?? "",
      other: program?.store_urls.other ?? "",
    },
    description: program?.description ?? "",
    features: program?.features.join("\n") ?? "",
    usage_guide: program?.usage_guide ?? "",
    category_id: program?.category?.id ?? "",
    tags: program?.tags ?? [],
    tags_draft: "",
    tech_stack: program?.tech_stack ?? [],
    tech_stack_draft: "",
    version: program?.version ?? "",
    github_url: program?.github_url ?? "",
  };
}

/** 고르기 전이면 종류와 상태가 빈 값이다. 검사를 통과하면 `ProgramInput`이다. */
type CleanValues = Omit<ProgramInput, "type" | "status"> &
  Pick<ProgramFormValues, "type" | "status">;

/** 서버와 같은 방법으로 다듬는다. 종류에 맞지 않는 항목도 모두 담는다. */
export function cleanValues(values: ProgramFormValues): CleanValues {
  const optional = (value: string) => clean(value) || null;
  return {
    type: values.type,
    name: clean(values.name),
    summary: clean(values.summary),
    status: values.status,
    visibility: values.visibility,
    website_url: optional(values.website_url),
    supported_os: operatingSystems.filter((os) => values.supported_os.includes(os)),
    download_url: optional(values.download_url),
    install_guide: clean(values.install_guide),
    store_urls: {
      google_play: optional(values.store_urls.google_play),
      app_store: optional(values.store_urls.app_store),
      other: optional(values.store_urls.other),
    },
    description: clean(values.description),
    features: values.features.split("\n").map(clean).filter(Boolean),
    usage_guide: clean(values.usage_guide),
    category_id: values.category_id || null,
    tags: addItems(values.tags, values.tags_draft),
    tech_stack: addItems(values.tech_stack, values.tech_stack_draft),
    version: optional(values.version),
    github_url: optional(values.github_url),
  };
}

function parseUrl(value: string): URL | undefined {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

/** API 계약 3.4. 마지막 판단은 서버가 한다. */
function isWebUrl(value: string): boolean {
  if (value.length > limits.url || !/^https?:\/\/[^\s/?#]\S*$/i.test(value)) return false;
  const url = parseUrl(value);
  return url !== undefined && !url.username && !url.password;
}

/** TRD 7.2의 `parse_github_url`과 같은 규칙. `owner/repo`를 준다. */
export function parseGithubUrl(value: string): string | undefined {
  const url = parseUrl(value);
  if (
    !url ||
    url.protocol !== "https:" ||
    !["github.com", "www.github.com"].includes(url.host) ||
    url.username
  ) {
    return undefined;
  }
  const [owner = "", name = ""] = url.pathname.split("/").filter(Boolean);
  const repo = name.replace(/\.git$/, "");
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(owner)) return undefined;
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(repo) || repo === "." || repo === "..") return undefined;
  return `${owner}/${repo}`;
}

export const GITHUB_URL_MESSAGE =
  "https://github.com/소유자/저장소 형식의 주소를 입력해 주세요.";

const required = (message: string, limit: number) =>
  z.string().min(1, { error: message, abort: true }).check(maxCharacters(limit));

const URL_MESSAGE = "http:// 또는 https://로 시작하는 주소를 입력해 주세요.";
const optionalUrl = z
  .string()
  .nullable()
  .refine((value) => value === null || isWebUrl(value), URL_MESSAGE);

function checked<T>(find: (value: T) => string | undefined) {
  return z.custom<T>().superRefine((value, context) => {
    const message = find(value);
    if (message) context.addIssue({ code: "custom", message });
  });
}

const markdown = maxLength(limits.markdown);

/** 문구는 UX 스펙 6.3, 6.4. `features`는 줄 번호를 알리려고 다듬기 전의 글로 검사한다. */
const fieldSchemas = {
  type: z.enum(programTypes, "종류를 골라 주세요."),
  name: required("이름을 입력해 주세요.", limits.name),
  summary: required("한 줄 소개를 입력해 주세요.", limits.summary),
  status: z.enum(programStatuses, "상태를 골라 주세요."),
  visibility: z.enum(visibilities),
  website_url: z
    .string("웹사이트는 접속 주소가 필요합니다.")
    .refine(isWebUrl, URL_MESSAGE),
  supported_os: z.array(z.enum(operatingSystems)),
  download_url: optionalUrl,
  install_guide: markdown,
  store_urls: z.object({ google_play: optionalUrl, app_store: optionalUrl, other: optionalUrl }),
  description: markdown,
  features: checked(findFeaturesError),
  usage_guide: markdown,
  category_id: z.string().nullable(),
  tags: checked((items: string[]) => findItemsError(items, itemRules.tags)),
  tech_stack: checked((items: string[]) => findItemsError(items, itemRules.tech_stack)),
  version: maxLength(limits.version).nullable(),
  github_url: z
    .string()
    .nullable()
    .refine(
      (value) => value === null || parseGithubUrl(value) !== undefined,
      GITHUB_URL_MESSAGE,
    ),
} satisfies Record<FieldKey, z.ZodType>;

/** 양식의 바깥에서 정해지는 검사 규칙 */
export interface ProgramFormContext {
  /** 버전 기록이 있으면 지금 버전의 이름을 비울 수 없다 (6단계 API 계약 4.4). */
  requiresVersion: boolean;
}

const requiredVersion = z
  .string("버전을 입력해 주세요.")
  .check(maxCharacters(limits.version));

/** 종류에 맞는 항목만 검사한다. 보낼 값은 `inputFor`로 따로 만든다. */
export const programResolver: Resolver<ProgramFormValues, ProgramFormContext> = (
  values,
  context,
  options,
) => {
  const schemas = {
    ...fieldSchemas,
    ...(context?.requiresVersion && { version: requiredVersion }),
  };
  const schema = z.object(
    Object.fromEntries(fieldsOf(values.type).map((key) => [key, schemas[key]])),
  );
  const cleaned = { ...cleanValues(values), features: values.features };
  const resolve = zodResolver(schema) as unknown as Resolver<
    ProgramFormValues,
    ProgramFormContext
  >;
  return resolve(cleaned as unknown as ProgramFormValues, context, options);
};

function pick(input: CleanValues, keys: FieldKey[]): Partial<ProgramInput> {
  return Object.fromEntries(keys.map((key) => [key, input[key]]));
}

/** 등록할 때 보내는 값. 종류에 맞는 항목만 있다. */
export function inputFor(values: ProgramFormValues): Partial<ProgramInput> {
  return pick(cleanValues(values), fieldsOf(values.type));
}

function comparable(key: FieldKey, input: CleanValues): string {
  // 서버는 태그를 이름순으로, 처음 저장된 표기로 준다.
  if (key === "tags") return JSON.stringify(input.tags.map((tag) => tag.toLowerCase()).sort());
  return JSON.stringify(input[key]);
}

function changedKeys(from: CleanValues, to: CleanValues): FieldKey[] {
  return allFields.filter((key) => comparable(key, from) !== comparable(key, to));
}

/** 저장하면 서로 달라지는 항목. 태그는 순서와 대소문자를 보지 않는다. */
export const differentKeys = (from: ProgramFormValues, to: ProgramFormValues): FieldKey[] =>
  changedKeys(cleanValues(from), cleanValues(to));

/**
 * 내가 고친 항목. `unsettled`는 저장을 보냈지만 결과를 모르는 항목이다. 서버의 값이 이미
 * 바뀌었을 수 있으므로 기준값으로 되돌렸어도 고친 것으로 본다.
 */
function editedKeys(base: Program, values: ProgramFormValues, unsettled: FieldKey[]): FieldKey[] {
  const changed = changedKeys(cleanValues(toFormValues(base)), cleanValues(values));
  const visible = fieldsOf(values.type);
  return allFields.filter(
    (key) => changed.includes(key) || (unsettled.includes(key) && visible.includes(key)),
  );
}

/** 수정할 때 보내는 값. 내가 고친 항목만 있다. */
export function changesFor(
  base: Program,
  values: ProgramFormValues,
  unsettled: FieldKey[] = [],
): Partial<ProgramInput> {
  const edited = editedKeys(base, values, unsettled);
  return pick(
    cleanValues(values),
    fieldsOf(values.type).filter((key) => edited.includes(key)),
  );
}

/** 이 저장으로 서버에서 바뀔 수 있는 항목. 종류가 바뀌어 서버가 지우는 것도 넣는다. */
export function affectedKeys(
  base: Program,
  values: ProgramFormValues,
  changes: Partial<ProgramInput>,
): FieldKey[] {
  return [...(Object.keys(changes) as FieldKey[]), ...findDroppedFields(base, values).erased];
}

/** 최신 내용이 내 입력과 같은지. 앞선 저장의 응답만 잃었다는 뜻이다. */
export function isAlreadySaved(latest: Program, values: ProgramFormValues): boolean {
  const input = cleanValues(values);
  // 서버는 GitHub 주소를 정리해 저장한다.
  const github = input.github_url && parseGithubUrl(input.github_url);
  if (github) input.github_url = `https://github.com/${github}`;
  const changed = changedKeys(cleanValues(toFormValues(latest)), input);
  return !fieldsOf(values.type).some((key) => changed.includes(key));
}

/** 그 사이에 남이 바꾼 항목과, 그중 내가 고친 항목과 겹치는 것 */
export function compareEdits(
  base: Program,
  latest: Program,
  values: ProgramFormValues,
  unsettled: FieldKey[] = [],
) {
  const before = cleanValues(toFormValues(base));
  const theirs = cleanValues(toFormValues(latest));
  const mine = cleanValues(values);
  const myChanges = editedKeys(base, values, unsettled);
  const different = changedKeys(theirs, mine);
  return changedKeys(before, theirs).map((key) => ({
    key,
    overlaps: myChanges.includes(key) && different.includes(key),
  }));
}

/** 내가 고친 항목은 그대로 두고 나머지를 최신 값으로 바꾼다. */
export function rebaseValues(
  base: Program,
  latest: Program,
  values: ProgramFormValues,
  unsettled: FieldKey[] = [],
): ProgramFormValues {
  const mine = editedKeys(base, values, unsettled);
  const kept = Object.fromEntries(mine.map((key) => [key, values[key]]));
  return {
    ...toFormValues(latest),
    ...kept,
    tags_draft: values.tags_draft,
    tech_stack_draft: values.tech_stack_draft,
  };
}

/** 저장된 내용으로 양식을 채우되, 저장을 보낸 뒤에 고친 항목은 그대로 둔다. */
export function keepLaterEdits(
  result: Program,
  sent: ProgramFormValues,
  now: ProgramFormValues,
): ProgramFormValues {
  const keys = Object.keys(now) as (keyof ProgramFormValues)[];
  const edited = keys.filter((key) => JSON.stringify(now[key]) !== JSON.stringify(sent[key]));
  return {
    ...toFormValues(result),
    ...Object.fromEntries(edited.map((key) => [key, now[key]])),
  };
}

/** 입력란의 글자가 하나라도 다른지 */
export function isEdited(from: ProgramFormValues, to: ProgramFormValues): boolean {
  return (Object.keys(from) as (keyof ProgramFormValues)[]).some(
    (key) => JSON.stringify(from[key]) !== JSON.stringify(to[key]),
  );
}

const hasValue = (value: CleanValues[FieldKey]) =>
  value !== null &&
  (typeof value === "string" || Array.isArray(value)
    ? value.length > 0
    : Object.values(value).some(Boolean));

/** 고른 종류에 맞지 않아 버려지는 값. 저장된 값이 지워지는 것과 저장되지 않는 것을 나눈다. */
export function findDroppedFields(base: Program | undefined, values: ProgramFormValues) {
  if (values.type === "") return { erased: [], unsaved: [] };
  const kept = fieldsOf(values.type);
  const input = cleanValues(values);
  const saved = cleanValues(toFormValues(base));
  const dropped = allFields.filter((key) => !kept.includes(key) && hasValue(input[key]));
  return {
    erased: dropped.filter((key) => hasValue(saved[key])),
    unsaved: dropped.filter((key) => !hasValue(saved[key])),
  };
}

/** 예: `지원 OS, 설치와 실행 방법이`. 조사는 받침이 있을 때와 없을 때의 순서로 준다. */
export function fieldListWithParticle(
  keys: FieldKey[],
  [afterConsonant, afterVowel]: readonly [string, string] = ["이", "가"],
): string {
  const text = keys.map((key) => fieldLabels[key]).join(", ");
  const last = text.charCodeAt(text.length - 1) - 0xac00;
  return text + (last >= 0 && last <= 11171 && last % 28 > 0 ? afterConsonant : afterVowel);
}

