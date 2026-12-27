import type { ReactNode, Ref } from "react";

const tones = {
  success: "border-success bg-success-bg text-success",
  info: "border-info bg-info-bg text-info",
};

export interface Notice {
  message: string;
  tone?: keyof typeof tones;
}

const noticeClass = (tone: keyof typeof tones) => `rounded-control border p-4 ${tones[tone]}`;

interface StatusNoticeProps {
  tone?: keyof typeof tones;
  /** 코드로 초점을 옮길 때 쓴다. */
  ref?: Ref<HTMLParagraphElement>;
  children: ReactNode;
}

/** 완료나 안내 알림 */
export function StatusNotice({ tone = "success", ref, children }: StatusNoticeProps) {
  return (
    <p ref={ref} role="status" tabIndex={-1} className={noticeClass(tone)}>
      {children}
    </p>
  );
}

interface NoticeRegionProps {
  notice: Notice | undefined;
  ref: Ref<HTMLDivElement>;
}

/** 한 화면에서 여러 번 바뀌는 알림. 글이 바뀔 때 읽히도록 자리는 항상 둔다. */
export function NoticeRegion({ notice, ref }: NoticeRegionProps) {
  return (
    <div ref={ref} role="status" tabIndex={-1} className="scroll-mt-4">
      {notice && <p className={noticeClass(notice.tone ?? "success")}>{notice.message}</p>}
    </div>
  );
}
