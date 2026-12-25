import { type ReactNode, useEffect, useId, useLayoutEffect, useRef } from "react";

import { buttonClass } from "./button-class";
import { FormAlert } from "./FormAlert";

interface ConfirmDialogProps {
  title: string;
  description: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  pendingLabel?: string;
  /** 처리하는 동안은 닫히지 않는다. */
  pending?: boolean;
  /** 실패한 이유. 새 오류마다 `key`를 바꿔 초점을 다시 준다. */
  failure?: { key: number; error: unknown };
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * 되돌릴 수 없는 동작을 확인하는 대화 상자. 열려 있는 동안만 그린다.
 * 뒤쪽 화면을 막고 초점을 가두는 일은 `showModal`이 한다. 닫은 뒤의 초점은 여는 쪽이 옮긴다.
 */
export function ConfirmDialog({
  title,
  description,
  confirmLabel,
  cancelLabel = "취소",
  pendingLabel = confirmLabel,
  pending = false,
  failure,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const id = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    cancelRef.current?.focus();
    return () => dialog.close();
  }, []);

  const cancel = () => {
    if (!pending) onCancel();
  };

  // 브라우저가 스스로 닫으면 화면 상태와 어긋난다. cancel 이벤트는 두 번째 Esc부터 막지 못할 수 있어
  // 키를 직접 받는다. 바깥을 눌러 초점이 body에 있을 때도 받도록 document에 건다.
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      cancel();
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  });

  const buttonState = "aria-disabled:cursor-default aria-disabled:opacity-70";

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      className="m-auto w-[calc(100%-2rem)] max-w-auth rounded-dialog bg-surface p-4 text-ink shadow-dialog backdrop:bg-ink/50 md:p-6"
      onCancel={(event) => {
        // 휴대폰의 뒤로 가기
        event.preventDefault();
        cancel();
      }}
    >
      <div className="flex flex-col gap-4">
        <h2 id={`${id}-title`} className="text-heading">
          {title}
        </h2>
        {failure && <FormAlert key={failure.key} error={failure.error} />}
        <div id={`${id}-description`}>{description}</div>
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
            className={`${buttonClass("danger")} ${buttonState}`}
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
      </div>
    </dialog>
  );
}
