import type { ReactNode } from "react";

import { Badge, type BadgeTone } from "../programs/badges";

interface CheckRowProps {
  /** 무엇을 확인하는지 */
  name: string;
  /** 상태의 이름 */
  badge: string;
  tone: BadgeTone;
  children: ReactNode;
}

/** `자동 확인`의 한 줄 */
export function CheckRow({ name, badge, tone, children }: CheckRowProps) {
  return (
    <div className="py-2.5 first:pt-0 last:pb-0">
      <dt className="text-caption text-muted">{name}</dt>
      <dd className="mt-1 flex min-w-0 flex-col items-start gap-1.5">
        <Badge tone={tone}>{badge}</Badge>
        {children}
      </dd>
    </div>
  );
}
