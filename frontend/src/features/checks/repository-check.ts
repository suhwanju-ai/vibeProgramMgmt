import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";

import { api } from "../../api/client";
import { isNotFound } from "../../api/errors";
import { assertSameMember, isCurrentMember, MemberChangedError } from "../auth/session";
import { programPath, programQuery, programsKey, type RepositoryCheck } from "../programs/program";
import { refreshAlerts } from "./alerts";

export const DISMISSED_MESSAGE =
  "이번 변경을 넘겼습니다. 저장소가 또 바뀌면 다시 알립니다.";

/**
 * 이번 변경 넘기기 (6단계 API 계약 5.2). 소유자만 할 수 있다.
 * 그사이 다른 커밋을 알아차렸으면 서버는 넘기지 않고 지금 상태(`changed`)를 준다.
 */
export function useDismissal(memberId: string, programId: string) {
  const queryClient = useQueryClient();
  const detailKey = programQuery(programId).queryKey;
  /** 다시 그리기 전에 연달아 눌러도 한 번만 보낸다. */
  const sending = useRef(false);
  const { mutate, isPending, error, submittedAt } = useMutation({
    mutationFn: async (changedAt: string) => {
      await assertSameMember(queryClient, memberId);
      return api.post<RepositoryCheck | null>(
        `${programPath(programId)}/repository-check/dismiss`,
        { changed_at: changedAt },
      );
    },
    onSuccess: async (check) => {
      if (!isCurrentMember(queryClient, memberId)) return;
      // 넘기기 전에 시작한 조회가 나중에 끝나 옛 상태로 되돌리지 않게 한다.
      await queryClient.cancelQueries({ queryKey: detailKey });
      queryClient.setQueryData(
        detailKey,
        (program) => program && { ...program, repository_check: check },
      );
      void queryClient.invalidateQueries({ queryKey: [...programsKey, "list"] });
      refreshAlerts(queryClient);
    },
    onError: (reason) => {
      // 지워졌거나 볼 수 없게 됐으면 상세가 404 화면으로 바뀐다.
      if (isNotFound(reason)) void queryClient.invalidateQueries({ queryKey: detailKey });
    },
  });

  return {
    dismiss: (changedAt: string, onDone: (check: RepositoryCheck | null) => void) => {
      if (sending.current) return;
      sending.current = true;
      mutate(changedAt, {
        onSuccess: (check) => {
          // 그사이 다른 사람으로 바뀌었으면 이 결과는 그 사람의 것이 아니다.
          if (isCurrentMember(queryClient, memberId)) onDone(check);
        },
        onSettled: () => {
          sending.current = false;
        },
      });
    },
    isPending,
    /** 버튼 아래에 보일 오류. `key`는 새 오류마다 다르다. */
    failure:
      error === null || isNotFound(error) || error instanceof MemberChangedError
        ? undefined
        : { key: submittedAt, error },
  };
}

export type Dismissal = ReturnType<typeof useDismissal>;
