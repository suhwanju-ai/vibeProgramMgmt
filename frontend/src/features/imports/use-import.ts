import { useEffect, useRef, useState } from "react";
import type { UseFormReturn } from "react-hook-form";

import { showFieldErrors } from "../../api/field-errors";
import {
  clean,
  type FieldKey,
  fieldsOf,
  GITHUB_URL_MESSAGE,
  parseGithubUrl,
  type ProgramFormValues,
} from "../programs/program-form";
import {
  type AutoValues,
  dropEdited,
  type FillReport,
  nextSourceJob,
  planFill,
  type SourceJob,
} from "./fill";
import type { ImportJob } from "./import-job";
import { type ImportJobView, useImportJob } from "./use-import-job";

const STOPPED =
  "결과를 양식에 채우지 않습니다. 앞선 정리가 끝난 뒤에 다시 시작할 수 있습니다.";
const DECLINED = "자료를 보내지 않았습니다. 직접 입력해 등록해 주세요.";
/** 등록할 때 꼭 있어야 하는 항목. 화면에 보이는 순서다. */
const requiredFields = ["type", "name", "summary", "status", "website_url"] as const;

/** 로그인이 끝났을 때 양식과 함께 남겨 두는 내용. 같은 작업을 두 번 채우지 않는다. */
export interface ImportedDraft {
  auto: AutoValues;
  result: { jobId: string; report: FillReport } | undefined;
  /** GitHub 주소를 이미 맞춘 작업. 그 뒤에 사용자가 비운 주소를 다시 채우지 않는다. */
  addressJobId: string | undefined;
  sourceJob: SourceJob | undefined;
}

/** 끝난 결과는 양식을 채운 뒤에 보여 준다. */
export type ImportView =
  | Exclude<ImportJobView, { kind: "done" }>
  | { kind: "filled"; job: ImportJob; report: FillReport };

/** 초점이 있는 입력란의 항목 이름 */
function focusedField(): string | undefined {
  const active = document.activeElement;
  const group = active?.closest<HTMLElement>("[data-field]");
  return group?.dataset.field ?? active?.getAttribute("name") ?? undefined;
}

interface ImportOptions {
  memberId: string;
  form: UseFormReturn<ProgramFormValues>;
  /** 등록 화면에서만 켠다. */
  enabled: boolean;
  /** 저장하는 중에는 시작하거나 채우지 않는다. */
  paused: boolean;
  restored: ImportedDraft | undefined;
  onFilled: () => void;
}

/** 등록 화면의 자동 정리 (UX 스펙 4장). 작업 ID를 주소의 `?import`에 남겨 이어서 본다. */
export function useImport({
  memberId,
  form,
  enabled,
  paused,
  restored,
  onFilled,
}: ImportOptions) {
  const { getValues, setValue, setError, clearErrors, subscribe } = form;
  const [result, setResult] = useState(restored?.result);
  const [auto, setAuto] = useState<AutoValues>(restored?.auto ?? {});
  /** `auto`의 지금 값. 양식이 바뀔 때마다 비교하므로 다시 그리기를 기다리지 않는다. */
  const latestAuto = useRef(auto);
  /** 값을 넣는 순간부터 맞아야 하므로 다시 그리기를 기다리지 않는다. */
  const sourceJob = useRef(restored?.sourceJob);
  const filledJobId = useRef(restored?.result?.jobId);
  const addressJobId = useRef(restored?.addressJobId);

  const importer = useImportJob({
    memberId,
    programId: null,
    param: "import",
    enabled,
    paused,
    inputFields: ["github_url"],
    isApplied: (job) => result?.jobId === job.id,
  });
  const { job, jobId, unavailable, isBusy, release, headingRef } = importer;

  function start() {
    if (isBusy() || unavailable) return;
    const url = clean(getValues("github_url"));
    if (!parseGithubUrl(url)) {
      const message = url ? GITHUB_URL_MESSAGE : "GitHub 저장소 주소를 입력해 주세요.";
      setError("github_url", { type: "import", message }, { shouldFocus: true });
      return;
    }
    clearErrors("github_url");
    importer.start(url, (error) => showFieldErrors(error, ["github_url"], setError));
  }

  function stopWaiting() {
    release(STOPPED);
    form.setFocus("github_url");
  }

  function decline() {
    if (isBusy()) return;
    release(DECLINED);
    const values = getValues();
    const visible = fieldsOf(values.type);
    const empty = requiredFields.find((key) => visible.includes(key) && !clean(values[key]));
    if (empty) form.setFocus(empty);
    else headingRef.current?.focus();
  }

  function fill(finished: ImportJob, draft: NonNullable<ImportJob["draft"]>) {
    filledJobId.current = finished.id;
    const plan = planFill(getValues(), draft, latestAuto.current, focusedField());
    // 하나씩 넣는 동안 아직 넣지 않은 항목을 사용자가 고친 것으로 보지 않게 한다.
    latestAuto.current = {};
    sourceJob.current = nextSourceJob(sourceJob.current, finished);
    const keys = Object.keys(plan.changes) as (keyof typeof plan.changes)[];
    for (const key of keys) setValue(key, plan.changes[key]!);
    setValue("github_url", finished.github_url);
    clearErrors([...keys, "github_url"]);
    latestAuto.current = plan.auto;
    setAuto(plan.auto);
    setResult({ jobId: finished.id, report: plan.report });
    onFilled();
  }

  useEffect(() => {
    if (paused || !job) return;
    // 새로 연 화면은 주소가 비어 있다. 작업을 처음 읽었을 때 한 번만 채운다.
    if (addressJobId.current !== job.id) {
      addressJobId.current = job.id;
      if (!clean(getValues("github_url"))) setValue("github_url", job.github_url);
    }
    if (job.draft && filledJobId.current !== job.id) fill(job, job.draft);
  });

  useEffect(
    () =>
      subscribe({
        formState: { values: true },
        callback: () => {
          const next = dropEdited(latestAuto.current, getValues());
          if (next === latestAuto.current) return;
          latestAuto.current = next;
          setAuto(next);
        },
      }),
    [subscribe, getValues],
  );

  const view: ImportView =
    importer.view.kind === "done"
      ? { kind: "filled", job: importer.view.job, report: result!.report }
      : importer.view;

  return {
    ...importer,
    view,
    start,
    stopWaiting,
    decline,
    isAutoFilled: (key: FieldKey) => key in auto,
    /** 저장할 때 함께 보낼 작업. 초안을 채운 적이 없으면 없다. */
    readSourceJob: () => sourceJob.current,
    /** 이어 보는 작업의 주소를 사용자가 비웠는지. 양식이 비어 있어도 남겨야 다시 채우지 않는다. */
    isAddressCleared: () =>
      jobId !== undefined && addressJobId.current === jobId && !clean(getValues("github_url")),
    /** 로그인이 끝났을 때 양식과 함께 남길 내용 */
    readDraft: (): ImportedDraft => ({
      auto: latestAuto.current,
      result,
      addressJobId: addressJobId.current,
      sourceJob: sourceJob.current,
    }),
  };
}

export type ProgramImport = ReturnType<typeof useImport>;
