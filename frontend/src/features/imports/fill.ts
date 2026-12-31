import {
  clean,
  type FieldKey,
  fieldLabels,
  fieldsOf,
  type ProgramFormValues,
} from "../programs/program-form";
import type { ImportDraft, ImportJob } from "./import-job";

/** 초안이 채우는 항목. 화면에 보이는 순서다. */
export const draftKeys = [
  "type",
  "name",
  "summary",
  "website_url",
  "install_guide",
  "description",
  "features",
  "usage_guide",
  "tags",
  "tech_stack",
  "version",
] as const satisfies readonly (FieldKey & keyof ImportDraft)[];
export type DraftKey = (typeof draftKeys)[number];

/** 채운 뒤 고치지 않은 항목과, 채웠을 때의 값 */
export type AutoValues = Partial<Record<FieldKey, string>>;

/** 채운 결과. 고른 종류에서 보이는 항목만 있다. */
export interface FillReport {
  filled: FieldKey[];
  kept: FieldKey[];
  empty: FieldKey[];
  undecided: FieldKey[];
}

export interface FillPlan {
  changes: Partial<ProgramFormValues>;
  auto: AutoValues;
  report: FillReport;
}

/** 태그와 기술 스택은 `추가`를 누르지 않은 글도 입력한 것으로 본다. */
function snapshot(values: ProgramFormValues, key: FieldKey): string {
  if (key === "tags") return JSON.stringify([values.tags, values.tags_draft]);
  if (key === "tech_stack") return JSON.stringify([values.tech_stack, values.tech_stack_draft]);
  return JSON.stringify(values[key]);
}

function isEmpty(values: ProgramFormValues, key: DraftKey): boolean {
  if (key === "tags") return values.tags.length === 0 && !clean(values.tags_draft);
  if (key === "tech_stack") return values.tech_stack.length === 0 && !clean(values.tech_stack_draft);
  return !clean(values[key]);
}

/** 양식이 들고 있는 모양으로 바꾼다. 확인되지 않은 값은 빈 값이다. */
export function formValue(draft: ImportDraft, key: DraftKey): string | string[] {
  if (key === "features") return draft.features.join("\n");
  if (key === "tags" || key === "tech_stack") return draft[key];
  return draft[key] ?? "";
}

/**
 * 초안으로 바꿀 값을 정한다. 비었거나 앞에서 채운 뒤 손대지 않은 항목만 바꾸고, 새 초안에 없으면 비운다.
 * 초점이 있는 입력란(`focused`)은 조합 중인 글자가 깨지지 않게 그대로 둔다.
 * 초안이 다루지 않는 항목(`covered`에 없는 것)은 앞에서 채운 값이 있어도 비우지 않는다.
 */
export function planFill(
  values: ProgramFormValues,
  draft: ImportDraft,
  previous: AutoValues,
  focused: string | undefined,
  covered: readonly DraftKey[] = draftKeys,
): FillPlan {
  const changes: Partial<Record<DraftKey, string | string[]>> = {};
  const kept: DraftKey[] = [];
  const filled: DraftKey[] = [];
  const auto: AutoValues = {};
  for (const key of draftKeys) {
    const value = formValue(draft, key);
    const hasValue = value.length > 0;
    const wasEmpty = isEmpty(values, key);
    if (!covered.includes(key)) {
      if (!wasEmpty) kept.push(key);
      if (key in previous) auto[key] = previous[key];
      continue;
    }
    const replaceable = wasEmpty || key in previous;
    if (!replaceable || (key === focused && (hasValue || !wasEmpty))) {
      kept.push(key);
      if (key in previous) auto[key] = previous[key];
    } else if (hasValue) {
      filled.push(key);
      changes[key] = value;
    } else if (!wasEmpty) {
      changes[key] = value;
    }
  }

  // 값의 모양은 `formValue`가 항목마다 맞춘다.
  const next = { ...values, ...(changes as Partial<ProgramFormValues>) };
  for (const key of filled) auto[key] = snapshot(next, key);
  const visible = fieldsOf(next.type);
  const shown = (keys: DraftKey[]) => keys.filter((key) => visible.includes(key));
  return {
    changes: changes as Partial<ProgramFormValues>,
    auto,
    report: {
      filled: shown(filled),
      kept: shown(kept),
      empty: shown(
        draftKeys.filter((key) => key !== "type" && !filled.includes(key) && !kept.includes(key)),
      ),
      undecided: ["status", "visibility", ...(next.type === "" ? (["type"] as const) : [])],
    },
  };
}

/** 사용자가 고친 항목을 뺀다. 바뀐 것이 없으면 받은 것을 그대로 준다. */
export function dropEdited(auto: AutoValues, values: ProgramFormValues): AutoValues {
  const keys = Object.keys(auto) as FieldKey[];
  const untouched = keys.filter((key) => snapshot(values, key) === auto[key]);
  if (untouched.length === keys.length) return auto;
  return Object.fromEntries(untouched.map((key) => [key, auto[key]]));
}

/** 저장할 때 `import_job_id`로 보낼 작업 */
export interface SourceJob {
  id: string;
  isPrivate: boolean;
}

/**
 * 초안을 채운 뒤에 보낼 작업. 비공개 저장소의 작업이 한 번 채운 양식은 끝까지 비공개 작업을 보낸다.
 * 사용자가 글을 다른 항목으로 옮길 수 있어, 비공개 내용이 남았는지 항목의 값으로는 알 수 없다 (UX 스펙 4.5).
 */
export function nextSourceJob(
  current: SourceJob | undefined,
  { id, is_private }: Pick<ImportJob, "id" | "is_private">,
): SourceJob {
  // 공개라고 확인된 저장소가 아니면 비공개로 본다.
  const isPrivate = is_private !== false;
  return current?.isPrivate && !isPrivate ? current : { id, isPrivate };
}

export const listLabels = (keys: FieldKey[]) => keys.map((key) => fieldLabels[key]).join(", ");
