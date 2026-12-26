import { buttonClass } from "./button-class";

interface SubmitButtonProps {
  pending: boolean;
  label: string;
  /** 보내는 동안의 글자 */
  pendingLabel: string;
  /** 한 화면에 같은 글자의 버튼이 있을 때 낭독 이름 앞에 붙이는 말 */
  subject?: string;
  /** 다른 일이 끝나기를 기다리는 중 */
  blocked?: boolean;
}

/** 초점을 잃지 않게 `disabled`를 쓰지 않는다. 다시 보내기는 양식이 막는다. */
export function SubmitButton({
  pending,
  label,
  pendingLabel,
  subject,
  blocked = false,
}: SubmitButtonProps) {
  const text = pending ? pendingLabel : label;
  return (
    <>
      <button
        type="submit"
        aria-label={subject && `${subject} ${text}`}
        aria-disabled={pending || blocked}
        className={`${buttonClass("primary")} aria-disabled:cursor-default aria-disabled:opacity-70`}
      >
        {text}
      </button>
      <p role="status" className="sr-only">
        {pending && pendingLabel}
      </p>
    </>
  );
}
