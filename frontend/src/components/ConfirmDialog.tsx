import { type ReactNode, useId, useRef } from "react";

import { buttonClass } from "./button-class";
import { Dialog } from "./Dialog";
import { FormAlert } from "./FormAlert";

export interface ConfirmFailure {
  /** 새 오류마다 바꿔 초점을 다시 준다. */
  key: number;
  error: unknown;
  /** 화면에서 덧붙이는 설명 */
  note?: string;
}

interface ConfirmDialogProps {
  title: string;
  description: ReactNode;
  confirmLabel: string;
  /** 되돌릴 수 있는 동작이면 `primary` */
  confirmVariant?: "danger" | "primary";
  cancelLabel?: string;
  pendingLabel?: string;
  /** 처리하는 동안은 닫히지 않는다. */
  pending?: boolean;
  /** 실패한 이유 */
  failure?: ConfirmFailure;
  onConfirm: () => void;
  onCancel: () => void;
}

/** 동작을 확인하는 대화 상자. 처음 초점은 `취소`다. */
export function ConfirmDialog({
  title,
  description,
  confirmLabel,
  confirmVariant = "danger",
  cancelLabel = "취소",
  pendingLabel = confirmLabel,
  pending = false,
  failure,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const descriptionId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);

  const cancel = () => {
    if (!pending) onCancel();
  };
  const buttonState = "aria-disabled:cursor-default aria-disabled:opacity-70";

  return (
    <Dialog title={title} describedBy={descriptionId} initialFocus={cancelRef} onClose={cancel}>
      {failure && (
        <FormAlert key={failure.key} error={failure.error}>
          {failure.note && <p className="mt-2">{failure.note}</p>}
        </FormAlert>
      )}
      <div id={descriptionId}>{description}</div>
      <div className="mt-2 flex flex-col gap-3 md:flex-row md:justify-end">
        <button
          ref={cancelRef}
          type="button"
          aria-disabled={pending}
          className={`${buttonClass("secondary")} ${buttonState}`}
          onClick={cancel}
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          aria-disabled={pending}
          className={`${buttonClass(confirmVariant)} ${buttonState}`}
          onClick={() => {
            if (!pending) onConfirm();
          }}
        >
          {pending ? pendingLabel : confirmLabel}
        </button>
      </div>
      <p role="status" className="sr-only">
        {pending && pendingLabel}
      </p>
    </Dialog>
  );
}
