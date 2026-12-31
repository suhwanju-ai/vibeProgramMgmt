import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent } from "react";

import { isNotFound } from "../../api/errors";
import { isCurrentMember, recheckMember } from "../auth/session";
import { refreshAlerts } from "../checks/alerts";
import { refreshFeedback } from "../feedback/feedback";
import { DeleteProgramDialog } from "./DeleteProgramDialog";
import { type ProgramItem, type ProgramList, programQuery, programsKey } from "./program";
import { type DeletionOutcome, useProgramDeletion } from "./use-program-deletion";

interface DeleteListedProgramProps {
  adminId: string;
  program: ProgramItem;
  /** 대화 상자를 닫고 결과를 알린다. */
  onDone: (outcome: DeletionOutcome) => void;
  onCancel: () => void;
}

/** 관리 목록에서 바로 지우기 (4단계 UX 스펙 4.4). 목록에는 파일 수가 없어 상세를 부른다. */
export function DeleteListedProgram({
  adminId,
  program,
  onDone,
  onCancel,
}: DeleteListedProgramProps) {
  const queryClient = useQueryClient();
  const deletion = useProgramDeletion(adminId, program.id, finish);
  const { data, error } = useQuery({
    ...programQuery(program.id),
    // 지운 뒤에 다시 불러 404를 받지 않게 한다.
    enabled: !deletion.isPending && !deletion.isSuccess,
  });

  function finish(outcome: DeletionOutcome) {
    if (!isCurrentMember(queryClient, adminId)) return;
    // 다시 부르는 동안 지운 줄이 남지 않게 먼저 뺀다.
    queryClient.setQueriesData<ProgramList>({ queryKey: [...programsKey, "list"] }, (list) => {
      const items = list?.items.filter(({ id }) => id !== program.id);
      if (!list || !items || items.length === list.items.length) return list;
      return { ...list, items, total: list.total - 1 };
    });
    onDone(outcome);
    queryClient.removeQueries({ queryKey: programQuery(program.id).queryKey });
    void queryClient.invalidateQueries({ queryKey: programsKey });
    // 받은 의견도 함께 지워졌다.
    refreshFeedback(queryClient);
    refreshAlerts(queryClient);
    recheckMember(queryClient);
  }

  const alreadyGone = isNotFound(error) && !deletion.isPending && !deletion.isSuccess;
  const finishGone = useEffectEvent(() => finish("gone"));
  useEffect(() => {
    // effect 안에서는 화면을 바로 다시 그릴 수 없으므로 한 박자 미룬다.
    if (alreadyGone) queueMicrotask(() => finishGone());
  }, [alreadyGone]);

  return (
    <DeleteProgramDialog
      name={program.name}
      ownerName={program.owner.name}
      program={data}
      deletion={deletion}
      onConfirm={() => deletion.mutate()}
      onCancel={onCancel}
    />
  );
}
