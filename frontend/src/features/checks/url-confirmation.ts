import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";

import { ApiError, isNotFound } from "../../api/errors";
import { assertSameMember, isCurrentMember, MemberChangedError } from "../auth/session";
import {
  fetchProgram,
  type Program,
  programQuery,
  storeSavedProgram,
  updateProgram,
} from "../programs/program";
import { refreshAlerts } from "./alerts";

interface Confirmation {
  program: Program;
  /** 그사이 프로그램이 바뀌어 저장하지 않았다. `program`은 새로 불러온 내용이다. */
  isConflict: boolean;
}

/**
 * 소유자가 지금 주소를 그대로 다시 저장한다 (6단계 API 계약 5.4). 그래야 서버가 소유자의 토큰을 쓴다.
 * 보지 못한 주소를 확인한 것이 되지 않게, 그사이 바뀌었으면 새 내용을 보이고 다시 누르게 한다.
 */
export function useUrlConfirmation(memberId: string, program: Program) {
  const queryClient = useQueryClient();
  /** 다시 그리기 전에 연달아 눌러도 한 번만 보낸다. */
  const sending = useRef(false);
  const { mutate, isPending, error, submittedAt } = useMutation({
    mutationFn: async ({ id, github_url, updated_at }: Program): Promise<Confirmation> => {
      await assertSameMember(queryClient, memberId);
      try {
        const saved = await updateProgram(id, { github_url, expected_updated_at: updated_at });
        return { program: saved, isConflict: false };
      } catch (reason) {
        if (!(reason instanceof ApiError) || reason.code !== "EDIT_CONFLICT") throw reason;
        return { program: await fetchProgram(queryClient, id), isConflict: true };
      }
    },
    onSuccess: async ({ program: latest }) => {
      // 저장하기 전에 시작한 조회가 나중에 끝나 옛 상태로 되돌리지 않게 한다.
      await queryClient.cancelQueries({ queryKey: programQuery(latest.id).queryKey });
      storeSavedProgram(queryClient, memberId, latest);
      refreshAlerts(queryClient);
    },
    onError: (reason, { id }) => {
      // 지워졌거나 볼 수 없게 됐으면 상세가 404 화면으로 바뀐다.
      if (isNotFound(reason)) {
        void queryClient.invalidateQueries({ queryKey: programQuery(id).queryKey });
      }
    },
  });

  return {
    confirm: (onDone: (result: Confirmation) => void) => {
      if (sending.current) return;
      sending.current = true;
      mutate(program, {
        onSuccess: (result) => {
          // 그사이 다른 사람으로 바뀌었으면 이 결과는 그 사람의 것이 아니다.
          if (isCurrentMember(queryClient, memberId)) onDone(result);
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
