import { ConfirmDialog } from "../../components/ConfirmDialog";
import type { Program } from "./program";
import type { useProgramDeletion } from "./use-program-deletion";

const FEEDBACK_LOSS = "받은 의견과 답변도 모두 지워집니다. 되돌릴 수 없습니다.";

function describeLoss({ icon, screenshots, installers }: Program): string {
  const images = screenshots.length + (icon ? 1 : 0);
  const parts = [
    images > 0 && `이미지 ${images}장`,
    installers.length > 0 && `설치 파일 ${installers.length}개`,
  ].filter(Boolean);
  const files = parts.length > 0 ? `${parts.join("과 ")}도 함께 지워집니다. ` : "";
  return `${files}${FEEDBACK_LOSS}`;
}

interface DeleteProgramDialogProps {
  name: string;
  /** 누구의 프로그램인지 알려야 할 때 */
  ownerName?: string;
  /** 아직 받지 못했으면 파일 수 없이 알린다. */
  program: Program | undefined;
  deletion: ReturnType<typeof useProgramDeletion>;
  onConfirm: () => void;
  onCancel: () => void;
}

/** 프로그램을 지우기 전의 확인 */
export function DeleteProgramDialog({
  name,
  ownerName,
  program,
  deletion,
  onConfirm,
  onCancel,
}: DeleteProgramDialogProps) {
  return (
    <ConfirmDialog
      title={`${name} 프로그램을 삭제할까요?`}
      description={
        <div className="flex flex-col gap-3">
          {ownerName !== undefined && (
            <p>
              등록자 <bdi>{ownerName}</bdi>
            </p>
          )}
          <p>
            {program
              ? describeLoss(program)
              : `올린 이미지와 설치 파일도 함께 지워집니다. ${FEEDBACK_LOSS}`}
          </p>
          {program?.is_owner === false && <p>등록한 회원에게 알림이 가지 않습니다.</p>}
        </div>
      }
      confirmLabel="프로그램 삭제"
      pendingLabel="삭제 중…"
      // 화면을 옮기거나 닫을 때까지 다시 누르지 못하게 한다.
      pending={deletion.isPending || deletion.isSuccess}
      failure={
        deletion.isError ? { key: deletion.submittedAt, error: deletion.error } : undefined
      }
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}
