import { buttonClass } from "./button-class";

interface SubmitButtonProps {
  pending: boolean;
  label: string;
  /** 보내는 동안의 글자 */
  pendingLabel: string;
}

/** 초점을 잃지 않게 `disabled`를 쓰지 않는다. 다시 보내기는 양식이 막는다. */
export function SubmitButton({ pending, label, pendingLabel }: SubmitButtonProps) {
  return (
    <>
      <button
        type="submit"
        aria-disabled={pending}
        className={`${buttonClass("primary")} aria-disabled:cursor-default aria-disabled:opacity-70`}
      >
        {pending ? pendingLabel : label}
      </button>
      <p role="status" className="sr-only">
        {pending && pendingLabel}
      </p>
    </>
  );
}
