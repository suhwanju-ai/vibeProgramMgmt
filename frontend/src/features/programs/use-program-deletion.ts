import { useMutation, useQueryClient } from "@tanstack/react-query";

import { isNotFound, isOutcomeUnknown } from "../../api/errors";
import { assertSameMember } from "../auth/session";
import { deleteProgram, fetchProgram } from "./program";

/** `gone`은 이미 없거나 볼 수 없는 프로그램이다. */
export type DeletionOutcome = "deleted" | "gone";

/**
 * 프로그램을 지우고 결과를 판단한다. 상세와 관리 목록이 함께 쓴다.
 * `onSuccess`는 기다리는 동안 대화 상자가 사라졌어도 부른다. 지운 상세를 다시 부르면 404 화면으로 바뀐다.
 */
export function useProgramDeletion(
  memberId: string,
  programId: string,
  onSuccess: (outcome: DeletionOutcome) => void | Promise<void>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (): Promise<DeletionOutcome> => {
      await assertSameMember(queryClient, memberId);
      try {
        await deleteProgram(programId);
        return "deleted";
      } catch (error) {
        if (isNotFound(error)) return "gone";
        if (!isOutcomeUnknown(error)) throw error;
        // 응답만 잃고 삭제는 됐을 수 있다.
        try {
          await fetchProgram(queryClient, programId);
        } catch (reason) {
          if (isNotFound(reason)) return "gone";
        }
        throw error;
      }
    },
    onSuccess,
  });
}
