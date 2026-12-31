import { buttonClass } from "../../components/button-class";
import type { Dismissal } from "./repository-check";

interface DismissButtonProps {
  dismissal: Dismissal;
  variant: "primary" | "secondary";
  /** 다른 일이 끝나기를 기다리는 중 */
  blocked?: boolean;
  onClick: () => void;
}

/** `이번 변경 넘기기`. 되돌릴 것이 없으므로 확인을 받지 않는다. 오류는 부르는 쪽이 아래에 둔다. */
export function DismissButton({
  dismissal: { isPending },
  variant,
  blocked = false,
  onClick,
}: DismissButtonProps) {
  return (
    <>
      <button
        type="button"
        aria-disabled={isPending || blocked}
        className={`${buttonClass(variant)} aria-disabled:cursor-default aria-disabled:opacity-70`}
        onClick={() => {
          if (!isPending && !blocked) onClick();
        }}
      >
        {isPending ? "넘기는 중…" : "이번 변경 넘기기"}
      </button>
      <p role="status" className="sr-only">
        {isPending && "넘기는 중…"}
      </p>
    </>
  );
}
