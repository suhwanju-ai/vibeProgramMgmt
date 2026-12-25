import type { ReactNode } from "react";

import { PageHeading } from "./PageHeading";

interface MessageScreenProps {
  title: string;
  description: ReactNode;
  actions?: ReactNode;
}

/** 403, 404, 오류 화면의 공통 구성 */
export function MessageScreen({ title, description, actions }: MessageScreenProps) {
  return (
    <div className="flex flex-col gap-4 md:py-12">
      <PageHeading screenName={title}>{title}</PageHeading>
      <div className="text-muted">{description}</div>
      {actions && <div className="mt-2 flex flex-col gap-3 md:flex-row">{actions}</div>}
    </div>
  );
}
