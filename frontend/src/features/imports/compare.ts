import type { Program, ProgramInput } from "../programs/program";
import {
  cleanValues,
  differentKeys,
  type FieldKey,
  fieldsOf,
  findDroppedFields,
  type ProgramFormValues,
  toFormValues,
} from "../programs/program-form";
import { draftKeys, formValue } from "./fill";
import type { ImportDraft, ImportJob } from "./import-job";

/** 비교하는 항목. 화면에 보이는 순서다. */
const compareKeys = [...draftKeys, "github_url"] as const;
export type CompareKey = (typeof compareKeys)[number];
export type Selection = ReadonlySet<CompareKey>;

/** 끝난 다시 정리 작업 */
export type FinishedJob = ImportJob & { draft: ImportDraft };

/** 초안에 있는 값만 바꾼 내용. `null`과 `[]`는 '확인되지 않음'이므로 저장된 값을 둔다. */
function withDraft(program: Program, job: FinishedJob): ProgramFormValues {
  const drafted = draftKeys
    .map((key) => [key, formValue(job.draft, key)] as const)
    .filter(([, value]) => value.length > 0);
  return { ...toFormValues(program), ...Object.fromEntries(drafted), github_url: job.github_url };
}

/** 저장된 값과 다른 항목. 종류에 맞는지는 보지 않는다. */
function changedByDraft(program: Program, job: FinishedJob): CompareKey[] {
  const keys = differentKeys(toFormValues(program), withDraft(program, job));
  // 대소문자만 다른 GitHub 주소는 같은 저장소다.
  const isSameRepo = program.github_url?.toLowerCase() === job.github_url.toLowerCase();
  return compareKeys.filter((key) => keys.includes(key) && !(key === "github_url" && isSameRepo));
}

/** 고른 항목을 적용한 뒤의 종류 */
const typeAfter = (program: Program, { draft }: FinishedJob, selected: Selection) =>
  selected.has("type") ? draft.type! : program.type;

/** 이 화면에서 새 초안의 종류로 바꿀 수 없는 까닭 */
export function findTypeBlock(program: Program, { draft }: FinishedJob): string | undefined {
  if (draft.type !== "website" || program.type === "website") return undefined;
  if (program.installers.length > 0) return "설치 파일을 먼저 삭제해 주세요.";
  if (!program.website_url && !draft.website_url) {
    return "접속 주소가 없어 여기서는 웹사이트로 바꿀 수 없습니다.";
  }
  return undefined;
}

/** 고른 종류를 기준으로 보여 줄 항목 */
export function compareDraft(program: Program, job: FinishedJob, selected: Selection) {
  const type = typeAfter(program, job, selected);
  const visible = fieldsOf(type);
  const isEmptyDraft = (key: CompareKey) =>
    key !== "github_url" && formValue(job.draft, key).length === 0;
  const saved = toFormValues(program);
  return {
    /** 달라진 항목 */
    rows: changedByDraft(program, job).filter((key) => visible.includes(key)),
    /** 새 초안에 없어 그대로 두는 항목 */
    untouched: compareKeys.filter(
      (key) => visible.includes(key) && isEmptyDraft(key) && saved[key].length > 0,
    ),
    /** 종류가 바뀌어 지워지는 항목 */
    erased: findDroppedFields(program, { ...saved, type }).erased,
  };
}

/** 지금 비교에서 고를 수 없는 항목을 뺀다. */
export function keepSelectable(
  program: Program,
  job: FinishedJob,
  selected: Selection,
): Selection {
  const next = new Set(selected);
  if (findTypeBlock(program, job) || !changedByDraft(program, job).includes("type")) {
    next.delete("type");
  }
  const { rows } = compareDraft(program, job, next);
  return new Set(rows.filter((key) => next.has(key)));
}

/** 두 내용 사이에 바뀐 항목 */
export function findChangedRows(before: Program, after: Program): CompareKey[] {
  const keys: FieldKey[] = differentKeys(toFormValues(before), toFormValues(after));
  return compareKeys.filter((key) => keys.includes(key));
}

/** 웹사이트로 바꾸는데 접속 주소를 고르지 않았는지 */
export const needsWebsiteUrl = (program: Program, job: FinishedJob, selected: Selection) =>
  typeAfter(program, job, selected) === "website" &&
  !program.website_url &&
  !selected.has("website_url");

/** 고른 항목만 담은 저장할 값 */
export function changesOf(
  program: Program,
  job: FinishedJob,
  keys: readonly CompareKey[],
): Partial<ProgramInput> {
  const values = cleanValues(withDraft(program, job));
  return Object.fromEntries(keys.map((key) => [key, values[key]]));
}

/** 고른 값이 이미 모두 저장되어 있는지. 적용됐는데 응답만 잃었다는 뜻이다. */
export function isApplied(
  latest: Program,
  job: FinishedJob,
  keys: readonly CompareKey[],
): boolean {
  const remaining = changedByDraft(latest, job);
  return !keys.some((key) => remaining.includes(key));
}

/** 비교에 보여 줄 두 값 */
export const valuesToCompare = (program: Program, job: FinishedJob) => ({
  saved: cleanValues(toFormValues(program)),
  drafted: cleanValues(withDraft(program, job)),
});
export type ComparedValues = ReturnType<typeof cleanValues>;
