import { ConfirmDialog } from "../../components/ConfirmDialog";

/** 지금 화면을 떠나면 잃는 것 */
export interface FormLoss {
  uploads: boolean;
  input: boolean;
}

interface FormLeaveDialogProps {
  loses: FormLoss;
  onLeave: () => void;
  onStay: () => void;
}

/** 파일을 함께 올리는 양식을 떠나려 할 때의 확인 */
export function FormLeaveDialog({ loses, onLeave, onStay }: FormLeaveDialogProps) {
  return (
    <ConfirmDialog
      title={loses.uploads ? "파일을 올리는 중입니다" : "저장하지 않고 나갈까요?"}
      description={
        loses.uploads
          ? `나가면 올리던 파일과 남은 파일은 올라가지 않습니다.${loses.input ? " 입력한 내용도 사라집니다." : ""}`
          : "입력한 내용이 사라집니다."
      }
      cancelLabel={loses.uploads ? "계속 올리기" : "계속 작성"}
      confirmLabel="나가기"
      onConfirm={onLeave}
      onCancel={onStay}
    />
  );
}
