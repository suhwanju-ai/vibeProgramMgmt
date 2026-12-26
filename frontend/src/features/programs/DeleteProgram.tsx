import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useNavigate } from "react-router";

import { isNotFound, isOutcomeUnknown } from "../../api/errors";
import { buttonClass } from "../../components/button-class";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { setPageNotice } from "../../page-notice";
import { assertSameMember, isCurrentMember, recheckMember } from "../auth/session";
import { deleteProgram, fetchProgram, type Program, programQuery, programsKey } from "./program";

function describeFiles({ icon, screenshots, installers }: Program): string {
  const images = screenshots.length + (icon ? 1 : 0);
  const parts = [
    images > 0 && `이미지 ${images}장`,
    installers.length > 0 && `설치 파일 ${installers.length}개`,
  ].filter(Boolean);
  const files = parts.length > 0 ? `${parts.join("과 ")}도 함께 지워집니다. ` : "";
  return `${files}되돌릴 수 없습니다.`;
}

/** 삭제 버튼과 확인 (UX 스펙 5.5) */
export function DeleteProgram({ memberId, program }: { memberId: string; program: Program }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const { queryKey } = programQuery(program.id);

  const deletion = useMutation({
    mutationFn: async (): Promise<"deleted" | "gone"> => {
      await assertSameMember(queryClient, memberId);
      try {
        await deleteProgram(program.id);
        return "deleted";
      } catch (error) {
        if (isNotFound(error)) return "gone";
        if (!isOutcomeUnknown(error)) throw error;
        // 응답만 잃고 삭제는 됐을 수 있다.
        try {
          await fetchProgram(queryClient, program.id);
        } catch (reason) {
          if (isNotFound(reason)) return "gone";
        }
        throw error;
      }
    },
    onSuccess: async (outcome) => {
      // 그사이 로그인이 끝났거나 다른 사람으로 바뀌었으면 그 사람의 화면을 건드리지 않는다.
      if (!isCurrentMember(queryClient, memberId)) return;
      setPageNotice(
        queryClient,
        outcome === "deleted"
          ? { memberId, message: `${program.name} 프로그램을 삭제했습니다.` }
          : {
              memberId,
              message: "이미 삭제되었거나 볼 수 없는 프로그램입니다.",
              tone: "info",
            },
      );
      // 돌아간 목록에 지운 카드가 잠깐 남지 않게 저장해 둔 목록을 버린다.
      queryClient.removeQueries({ queryKey: [...programsKey, "list"] });
      // 관리자가 남의 프로그램을 지웠으면 내 프로그램에서는 확인할 수 없다.
      await navigate(program.is_owner ? "/my/programs" : "/", { replace: true });
      queryClient.removeQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: programsKey });
      recheckMember(queryClient);
    },
  });

  function closeDialog() {
    // 대화 상자가 닫혀야 뒤쪽 버튼이 초점을 받을 수 있다.
    flushSync(() => setConfirming(false));
    buttonRef.current?.focus();
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={buttonClass("danger")}
        onClick={() => {
          deletion.reset();
          setConfirming(true);
          // 화면을 연 뒤 파일이 늘었을 수 있다.
          void queryClient.invalidateQueries({ queryKey });
        }}
      >
        삭제
      </button>
      {confirming && (
        <ConfirmDialog
          title={`${program.name} 프로그램을 삭제할까요?`}
          description={describeFiles(program)}
          confirmLabel="프로그램 삭제"
          pendingLabel="삭제 중…"
          // 옮길 때까지 다시 누르지 못하게 한다.
          pending={deletion.isPending || deletion.isSuccess}
          failure={
            deletion.isError
              ? { key: deletion.submittedAt, error: deletion.error }
              : undefined
          }
          onConfirm={() => deletion.mutate()}
          onCancel={closeDialog}
        />
      )}
    </>
  );
}
