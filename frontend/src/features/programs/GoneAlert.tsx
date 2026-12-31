import type { ReactNode } from "react";

/** 누른 카드가 곧 목록에서 빠지므로 카드가 아니라 목록 위에서 알린다. */
export function GoneAlert({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="rounded-control border border-info bg-info-bg p-4 text-info">
      {children}
    </p>
  );
}
