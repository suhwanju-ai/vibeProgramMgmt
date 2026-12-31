import type { ReactNode } from "react";

import { externalUrl } from "../external-url";

interface ExternalLinkProps {
  /** 회원이 넣은 주소. 서버가 검사했어도 다시 확인한다. */
  url: string | null;
  className: string;
  /** 옆에 이동할 호스트를 보여 준다. */
  showHost?: boolean;
  /** 호스트의 글자색 */
  hostClass?: string;
  children: ReactNode;
}

/** 회원이 넣은 주소로 나가는 링크. http나 https가 아니면 그리지 않는다. */
export function ExternalLink({
  url,
  className,
  showHost,
  hostClass = "text-muted",
  children,
}: ExternalLinkProps) {
  const target = externalUrl(url);
  if (!target) return null;
  const link = (
    <a
      href={target.href}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className={className}
    >
      {children}(새 탭)
    </a>
  );
  if (!showHost) return link;
  return (
    <div className="flex flex-col gap-1 md:flex-row md:items-center md:gap-3">
      <div className="shrink-0">{link}</div>
      <span className={`min-w-0 text-caption ${hostClass}`}>{target.host}</span>
    </div>
  );
}
