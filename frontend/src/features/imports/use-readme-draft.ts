import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { ApiError, describeError, isOutcomeUnknown } from "../../api/errors";
import {
  assertSameMember,
  MemberChangedError,
  recheckMember,
  updateRemainingImports,
} from "../auth/session";
import type { DraftKey, FillReport } from "./fill";
import { type ImportDraft, isDailyLimit } from "./import-job";
import {
  coveredKeys,
  draftFromReadme,
  ReadmeFileError,
  type ReadmeResult,
  readReadme,
  toImportDraft,
} from "./readme-draft";
import { usePanelFocus } from "./use-panel-focus";

export type ReadmeView =
  | { kind: "idle" }
  | { kind: "waiting"; fileName: string }
  /** 회원이 결과를 기다리지 않기로 했다. */
  | { kind: "stopped" }
  /** 고른 파일로는 정리할 수 없다. */
  | { kind: "invalid"; message: string }
  | { kind: "limit"; message: string }
  | { kind: "error"; error: unknown }
  | { kind: "filled"; file: File; result: ReadmeResult; report: FillReport };

const resultKinds = ["filled"];

const isInProgress = (error: unknown) =>
  error instanceof ApiError && error.code === "IMPORT_IN_PROGRESS";

interface ReadmeDraftOptions {
  memberId: string;
  /** 저장하는 중에는 채우지 않는다. */
  paused: boolean;
  /** 초안을 양식에 옮긴다. */
  onDraft: (draft: ImportDraft, covered: readonly DraftKey[]) => FillReport;
}

/**
 * README.md로 초안 만들기 (F25). 작업을 확인하는 주소가 없어 응답을 끝까지 기다리고,
 * 화면을 떠나면 결과를 받을 수 없다.
 */
export function useReadmeDraft({ memberId, paused, onDraft }: ReadmeDraftOptions) {
  const queryClient = useQueryClient();
  const [stopped, setStopped] = useState(false);
  const [applied, setApplied] = useState<{ result: ReadmeResult; report: FillReport }>();
  /** 기다리는 요청. 다시 그리기 전에 연달아 골라도 한 번만 보낸다. */
  const running = useRef<AbortController>(undefined);

  const mutation = useMutation({
    mutationFn: async ({ file, signal }: { file: File; signal: AbortSignal }) => {
      const readme = await readReadme(file);
      await assertSameMember(queryClient, memberId);
      let result: ReadmeResult;
      try {
        result = await draftFromReadme(readme, signal);
      } catch (error) {
        if (signal.aborted) throw error;
        if (isDailyLimit(error)) await updateRemainingImports(queryClient, memberId, 0);
        // 응답을 잃은 요청이나 다른 탭에서 시작한 작업도 횟수에 든다.
        else if (isInProgress(error) || isOutcomeUnknown(error)) {
          recheckMember(queryClient);
        }
        throw error;
      }
      if (result.remaining_today !== null) {
        await updateRemainingImports(queryClient, memberId, result.remaining_today);
      }
      return result;
    },
  });
  const { data: result, error, variables } = mutation;
  const waiting = mutation.isPending || (result !== undefined && applied?.result !== result);

  function start(file: File) {
    if (paused || waiting || running.current) return;
    const controller = new AbortController();
    running.current = controller;
    setStopped(false);
    mutation.mutate(
      { file, signal: controller.signal },
      {
        onSettled: () => {
          running.current = undefined;
        },
      },
    );
  }

  function stop() {
    running.current?.abort();
    running.current = undefined;
    mutation.reset();
    setStopped(true);
    // 서버에서는 이미 시작되어 횟수에 들었을 수 있다.
    recheckMember(queryClient);
  }

  useEffect(() => {
    if (paused || !result || applied?.result === result) return;
    setApplied({ result, report: onDraft(toImportDraft(result), coveredKeys(result)) });
  });

  // 화면을 떠나면 결과를 쓸 곳이 없다.
  useEffect(() => () => running.current?.abort(), []);

  function findView(): ReadmeView {
    if (waiting) return { kind: "waiting", fileName: variables!.file.name };
    if (stopped) return { kind: "stopped" };
    if (result) return { kind: "filled", file: variables!.file, result, report: applied!.report };
    if (!error || error instanceof MemberChangedError) return { kind: "idle" };
    if (error instanceof ReadmeFileError) return { kind: "invalid", message: error.message };
    if (error instanceof ApiError && error.code === "VALIDATION_ERROR" && error.fields.readme) {
      return { kind: "invalid", message: error.fields.readme };
    }
    if (isDailyLimit(error)) return { kind: "limit", message: describeError(error).message };
    return { kind: "error", error };
  }
  const view = findView();
  const { headingRef, panelProps } = usePanelFocus(view.kind, resultKinds, false);

  return { view, waiting, start, stop, headingRef, panelProps };
}
