import { DELETE_INSTALLERS_FIRST, type Program, type ProgramInput } from "../programs/program";
import {
  cleanValues,
  differentKeys,
  type FieldKey,
  fieldsOf,
  findDroppedFields,
  type ProgramFormValues,
  toFormValues,
} from "../programs/program-form";
import { type DraftKey, draftKeys, formValue } from "./fill";
import type { ImportDraft, ImportJob } from "./import-job";

/** 비교하는 항목. 화면에 보이는 순서다. */
const compareKeys = [...draftKeys, "github_url"] as const;
export type CompareKey = (typeof compareKeys)[number];
export type Selection = ReadonlySet<CompareKey>;

/** 끝난 다시 정리 작업 */
export type FinishedJob = ImportJob & { draft: ImportDraft };

/** README.md로 만든 초안. 서버에 남지 않으므로 작업 ID도 GitHub 주소도 없다. */
export interface ReadmeSource {
  /** 이 화면에서 초안끼리 나누는 이름. 서버에 보내지 않는다. */
  id: string;
  draft: ImportDraft;
  /** 초안이 다루는 항목. 나머지는 비교하지 않는다. */
  covered: readonly DraftKey[];
}

/** 지금 내용과 비교할 초안 */
export type CompareSource = FinishedJob | ReadmeSource;

export const isReadme = (source: CompareSource): source is ReadmeSource => "covered" in source;

/** 초안이 다루는 항목 */
const coveredBy = (source: CompareSource): readonly CompareKey[] =>
  isReadme(source) ? source.covered : compareKeys;

/** 초안에 있는 값만 바꾼 내용. `null`과 `[]`는 '확인되지 않음'이므로 저장된 값을 둔다. */
function withDraft(program: Program, source: CompareSource): ProgramFormValues {
  const covered = coveredBy(source);
  const drafted = draftKeys
    .filter((key) => covered.includes(key))
    .map((key) => [key, formValue(source.draft, key)] as const)
    .filter(([, value]) => value.length > 0);
  return {
    ...toFormValues(program),
    ...Object.fromEntries(drafted),
    ...(!isReadme(source) && { github_url: source.github_url }),
  };
}

/** 저장된 값과 다른 항목. 종류에 맞는지는 보지 않는다. */
function changedByDraft(program: Program, source: CompareSource): CompareKey[] {
  const keys = differentKeys(toFormValues(program), withDraft(program, source));
  // 대소문자만 다른 GitHub 주소는 같은 저장소다.
  const isSameRepo =
    !isReadme(source) && program.github_url?.toLowerCase() === source.github_url.toLowerCase();
  return compareKeys.filter((key) => keys.includes(key) && !(key === "github_url" && isSameRepo));
}

/** 고른 항목을 적용한 뒤의 종류 */
const typeAfter = (program: Program, { draft }: CompareSource, selected: Selection) =>
  selected.has("type") ? draft.type! : program.type;

/** 이 화면에서 새 초안의 종류로 바꿀 수 없는 까닭 */
export function findTypeBlock(program: Program, source: CompareSource): string | undefined {
  const { draft } = source;
  // README 초안이 다루지 않는 접속 주소가 종류 때문에 지워지지 않게 한다.
  if (isReadme(source) && draft.type && draft.type !== "website" && program.website_url) {
    return "접속 주소가 지워지므로 여기서는 종류를 바꿀 수 없습니다.";
  }
  if (draft.type !== "website" || program.type === "website") return undefined;
  if (program.installers.length + program.previous_installer_count > 0) {
    return DELETE_INSTALLERS_FIRST;
  }
  if (!program.website_url && !draft.website_url) {
    return "접속 주소가 없어 여기서는 웹사이트로 바꿀 수 없습니다.";
  }
  return undefined;
}

/** 고른 종류를 기준으로 보여 줄 항목 */
export function compareDraft(program: Program, source: CompareSource, selected: Selection) {
  const type = typeAfter(program, source, selected);
  const visible = fieldsOf(type);
  const isEmptyDraft = (key: CompareKey) =>
    key !== "github_url" && formValue(source.draft, key).length === 0;
  const saved = toFormValues(program);
  return {
    /** 달라진 항목 */
    rows: changedByDraft(program, source).filter((key) => visible.includes(key)),
    /** 새 초안에 없어 그대로 두는 항목 */
    untouched: coveredBy(source).filter(
      (key) => visible.includes(key) && isEmptyDraft(key) && saved[key].length > 0,
    ),
    /** 종류가 바뀌어 지워지는 항목 */
    erased: findDroppedFields(program, { ...saved, type }).erased,
  };
}

/** 지금 비교에서 고를 수 없는 항목을 뺀다. */
export function keepSelectable(
  program: Program,
  source: CompareSource,
  selected: Selection,
): Selection {
  const next = new Set(selected);
  if (findTypeBlock(program, source) || !changedByDraft(program, source).includes("type")) {
    next.delete("type");
  }
  const { rows } = compareDraft(program, source, next);
  return new Set(rows.filter((key) => next.has(key)));
}

/** 두 내용 사이에 바뀐 항목 */
export function findChangedRows(before: Program, after: Program): CompareKey[] {
  const keys: FieldKey[] = differentKeys(toFormValues(before), toFormValues(after));
  return compareKeys.filter((key) => keys.includes(key));
}

/** 버전을 고르면 이름만 고칠지 새 버전으로 남길지 물어야 하는지. 나눌 것이 없으면 이름만 채운다. */
export const needsVersionMode = (program: Program) =>
  program.version !== null || program.installers.length > 0 || program.version_count > 0;

/** 웹사이트로 바꾸는데 접속 주소를 고르지 않았는지 */
export const needsWebsiteUrl = (program: Program, source: CompareSource, selected: Selection) =>
  typeAfter(program, source, selected) === "website" &&
  !program.website_url &&
  !selected.has("website_url");

/** 고른 항목만 담은 저장할 값 */
export function changesOf(
  program: Program,
  source: CompareSource,
  keys: readonly CompareKey[],
): Partial<ProgramInput> {
  const values = cleanValues(withDraft(program, source));
  return Object.fromEntries(keys.map((key) => [key, values[key]]));
}

/** 고른 값이 이미 모두 저장되어 있는지. 적용됐는데 응답만 잃었다는 뜻이다. */
export function isApplied(
  latest: Program,
  source: CompareSource,
  keys: readonly CompareKey[],
): boolean {
  const remaining = changedByDraft(latest, source);
  return !keys.some((key) => remaining.includes(key));
}

/** 비교에 보여 줄 두 값 */
export const valuesToCompare = (program: Program, source: CompareSource) => ({
  saved: cleanValues(toFormValues(program)),
  drafted: cleanValues(withDraft(program, source)),
});
export type ComparedValues = ReturnType<typeof cleanValues>;
