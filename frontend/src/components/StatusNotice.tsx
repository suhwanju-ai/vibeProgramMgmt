import type { ReactNode, Ref } from "react";

const tones = {
  success: "border-success bg-success-bg text-success",
  info: "border-info bg-info-bg text-info",
};

interface StatusNoticeProps {
  tone?: keyof typeof tones;
  /** 코드로 초점을 옮길 때 쓴다. */
  ref?: Ref<HTMLParagraphElement>;
  children: ReactNode;
}

/** 완료나 안내 알림 */
export function StatusNotice({ tone = "success", ref, children }: StatusNoticeProps) {
  return (
    <p
      ref={ref}
      role="status"
      tabIndex={-1}
      className={`rounded-control border p-4 ${tones[tone]}`}
    >
      {children}
    </p>
  );
}
