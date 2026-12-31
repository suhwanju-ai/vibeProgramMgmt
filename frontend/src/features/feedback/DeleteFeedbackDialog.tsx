import { useMutation, useQueryClient } from "@tanstack/react-query";

import { ConfirmDialog } from "../../components/ConfirmDialog";
import { MemberChangedError } from "../auth/session";
import {
  deleteFeedback,
  dropFeedback,
  type Feedback,
  type FeedbackDeletion,
  kindNames,
} from "./feedback";

const EXCERPT = 100;

function excerpt(body: string): string {
  const characters = [...body];
  return characters.length > EXCERPT ? `${characters.slice(0, EXCERPT).join("")}…` : body;
}

interface DeleteFeedbackDialogProps {
  memberId: string;
  feedback: Feedback;
  /** 대화 상자를 닫고 결과를 알린다. */
  onDone: (outcome: FeedbackDeletion) => void;
  onCancel: () => void;
}

/** 의견을 지우기 전의 확인 (5단계 UX 스펙 6.5) */
export function DeleteFeedbackDialog({
  memberId,
  feedback,
  onDone,
  onCancel,
}: DeleteFeedbackDialogProps) {
  const queryClient = useQueryClient();
  const deletion = useMutation({
    mutationFn: () => deleteFeedback(queryClient, memberId, feedback.id),
    onSuccess: () => dropFeedback(queryClient, memberId, feedback.id),
  });
  return (
    <ConfirmDialog
      title="이 의견을 삭제할까요?"
      description={
        <div className="flex flex-col gap-3">
          <p className="text-label">
            <bdi>{feedback.program.name}</bdi> · {kindNames[feedback.kind]}
          </p>
          <p>
            <bdi>{excerpt(feedback.body)}</bdi>
          </p>
          <p>
            {feedback.reply !== null && "답변도 함께 지워집니다. "}되돌릴 수 없습니다.
            {/* 작성자가 아닌데 지울 수 있으면 관리자다. */}
            {!feedback.is_author && " 작성자에게 알림이 가지 않습니다."}
          </p>
        </div>
      }
      confirmLabel="의견 삭제"
      pendingLabel="삭제 중…"
      pending={deletion.isPending || deletion.isSuccess}
      failure={
        deletion.isError && !(deletion.error instanceof MemberChangedError)
          ? { key: deletion.submittedAt, error: deletion.error }
          : undefined
      }
      onConfirm={() => deletion.mutate(undefined, { onSuccess: onDone })}
      onCancel={onCancel}
    />
  );
}
