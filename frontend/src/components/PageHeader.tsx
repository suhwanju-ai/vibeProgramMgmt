import type { ReactNode } from "react";

interface PageHeaderProps {
  /** 제목 위의 짧은 영문. 장식이라 낭독하지 않는다. */
  eyebrow: string;
  /** 제목 아래의 설명 */
  description?: ReactNode;
  /** 제목 오른쪽의 버튼이나 링크 */
  action?: ReactNode;
  /** `PageHeading` */
  children: ReactNode;
}

export function Eyebrow({ children }: { children: string }) {
  return (
    <p aria-hidden="true" className="font-mono text-caption tracking-[0.14em] text-primary">
      {children}
    </p>
  );
}

/** 화면 맨 위의 영문 머리글, 제목, 설명, 주 버튼 */
export function PageHeader({ eyebrow, description, action, children }: PageHeaderProps) {
  return (
    <div className="flex flex-col gap-2">
      <Eyebrow>{eyebrow}</Eyebrow>
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between md:gap-6">
        <div className="flex min-w-0 flex-col gap-1">
          {children}
          {description && <div className="text-label font-normal text-muted">{description}</div>}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
    </div>
  );
}
