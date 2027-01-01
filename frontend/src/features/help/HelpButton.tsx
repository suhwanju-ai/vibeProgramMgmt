import { Icon } from "../../components/Icon";
import { useHelp } from "./help-context";

const names = {
  answer: "AI 도움말, 새 답 있음",
  failure: "AI 도움말, 확인할 오류 있음",
};

/** 위쪽 막대에서 패널을 여는 버튼. 768px 미만에서는 아이콘만 보인다. */
export function HelpButton() {
  const { state, buttonRef, questionRef, open } = useHelp();
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-haspopup="dialog"
      aria-label={state.unseen ? names[state.unseen] : "AI 도움말"}
      // 좁은 화면에서는 확인 없이 실행되는 로그아웃과 8px 띄운다.
      className="mr-1 inline-flex size-11 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control text-label text-primary transition-colors hover:bg-surface md:mr-2 md:w-auto md:px-3"
      onClick={() => {
        if (state.open) questionRef.current?.focus();
        else open();
      }}
    >
      <span className="relative">
        <Icon name="help" />
        {state.unseen && (
          <span
            aria-hidden="true"
            className="absolute -top-1 -right-1 size-2.5 rounded-full bg-primary"
          />
        )}
      </span>
      <span className="hidden md:inline">AI 도움말</span>
    </button>
  );
}
