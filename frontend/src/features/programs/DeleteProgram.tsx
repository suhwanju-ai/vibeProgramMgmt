import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useNavigate } from "react-router";

import { buttonClass } from "../../components/button-class";
import { setPageNotice } from "../../page-notice";
import { isCurrentMember, recheckMember } from "../auth/session";
import { refreshAlerts } from "../checks/alerts";
import { refreshFeedback } from "../feedback/feedback";
import { DeleteProgramDialog } from "./DeleteProgramDialog";
import { type Program, programDeletedState, programQuery, programsKey } from "./program";
import { type DeletionOutcome, useProgramDeletion } from "./use-program-deletion";

/** 상세의 삭제 버튼과 확인 (2단계 UX 스펙 5.5, 4단계 5장) */
export function DeleteProgram({ memberId, program }: { memberId: string; program: Program }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const { queryKey } = programQuery(program.id);
  const deletion = useProgramDeletion(memberId, program.id, leave);

  async function leave(outcome: DeletionOutcome) {
    // 그사이 로그인이 끝났거나 다른 사람으로 바뀌었으면 그 사람의 화면을 건드리지 않는다.
    if (!isCurrentMember(queryClient, memberId)) return;
    const goneMessage = program.is_owner
      ? "이미 삭제되었거나 볼 수 없는 프로그램입니다."
      : "이미 삭제된 프로그램입니다.";
    setPageNotice(
      queryClient,
      outcome === "deleted"
        ? { memberId, message: `${program.name} 프로그램을 삭제했습니다.` }
        : { memberId, message: goneMessage, tone: "info" },
    );
    // 돌아간 목록에 지운 프로그램이 잠깐 남지 않게 저장해 둔 목록을 버린다.
    queryClient.removeQueries({ queryKey: [...programsKey, "list"] });
    // 남의 프로그램은 관리자만 지울 수 있다.
    await navigate(program.is_owner ? "/my/programs" : "/admin/programs", {
      replace: true,
      state: programDeletedState(program.id),
    });
    queryClient.removeQueries({ queryKey });
    void queryClient.invalidateQueries({ queryKey: programsKey });
    // 받은 의견도 함께 지워졌다.
    refreshFeedback(queryClient);
    refreshAlerts(queryClient);
    recheckMember(queryClient);
  }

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
        <DeleteProgramDialog
          name={program.name}
          ownerName={program.is_owner ? undefined : program.owner.name}
          program={program}
          deletion={deletion}
          onConfirm={() => deletion.mutate()}
          onCancel={closeDialog}
        />
      )}
    </>
  );
}
