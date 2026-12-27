import { type ReactNode, type RefObject, useEffect, useId, useLayoutEffect, useRef } from "react";

interface DialogProps {
  title: string;
  /** 열릴 때 함께 읽을 설명의 `id` */
  describedBy: string;
  /** 처음 초점을 받을 요소. 없으면 제목이다. */
  initialFocus?: RefObject<HTMLElement | null>;
  /** Esc와 휴대폰의 뒤로 가기 */
  onClose: () => void;
  children: ReactNode;
}

/**
 * 대화 상자의 틀. 열려 있는 동안만 그린다.
 * 뒤쪽 화면을 막고 초점을 가두는 일은 `showModal`이 한다. 닫은 뒤의 초점은 여는 쪽이 옮긴다.
 */
export function Dialog({ title, describedBy, initialFocus, onClose, children }: DialogProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    (initialFocus ?? titleRef).current?.focus();
    return () => dialog.close();
  }, [initialFocus]);

  // 브라우저가 스스로 닫으면 화면 상태와 어긋난다. cancel 이벤트는 두 번째 Esc부터 막지 못할 수 있어
  // 키를 직접 받는다. 바깥을 눌러 초점이 body에 있을 때도 받도록 document에 건다.
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  });

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={describedBy}
      className="m-auto w-[calc(100%-2rem)] max-w-auth rounded-dialog bg-surface p-4 text-ink shadow-dialog backdrop:bg-ink/50 md:p-6"
      onCancel={(event) => {
        // 휴대폰의 뒤로 가기
        event.preventDefault();
        onClose();
      }}
    >
      <div className="flex flex-col gap-4">
        <h2 id={titleId} ref={titleRef} tabIndex={-1} className="text-heading">
          {title}
        </h2>
        {children}
      </div>
    </dialog>
  );
}
