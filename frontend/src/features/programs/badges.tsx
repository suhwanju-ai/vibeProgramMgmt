import { type ProgramStatus, statusNames, type Visibility, visibilityNames } from "./program";

const statusClasses: Record<ProgramStatus, string> = {
  developing: "bg-info-bg text-info",
  operating: "bg-success-bg text-success",
  stopped: "bg-warning-bg text-warning",
};

const badgeTones = {
  success: "bg-success-bg text-success",
  info: "bg-info-bg text-info",
  warning: "bg-warning-bg text-warning",
  danger: "bg-danger-bg text-danger",
  tile: "bg-tile text-muted",
};
export type BadgeTone = keyof typeof badgeTones;

/** 자동 확인의 결과. 뜻은 글자가 전하고 색은 보조다. */
export function Badge({ tone, children }: { tone: BadgeTone; children: string }) {
  return (
    <span
      className={`inline-block rounded-control px-3 py-1 text-caption whitespace-nowrap ${badgeTones[tone]}`}
    >
      {children}
    </span>
  );
}

export function StatusBadge({ status }: { status: ProgramStatus }) {
  return (
    <span className={`inline-block rounded-control px-3 py-1 text-caption ${statusClasses[status]}`}>
      {statusNames[status]}
    </span>
  );
}

const dotClasses: Record<ProgramStatus, string> = {
  developing: "bg-dot-developing",
  operating: "bg-dot-operating",
  stopped: "bg-dot-stopped",
};

/** 카드에서 쓰는 가벼운 상태 표시 */
export function StatusDot({ status }: { status: ProgramStatus }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-caption text-muted">
      <span aria-hidden="true" className={`size-1.5 rounded-full ${dotClasses[status]}`} />
      {statusNames[status]}
    </span>
  );
}

/** 공개 범위와 관계없이 관리자만 볼 수 있다. 관리자가 아니면 서버가 `owner.suspended`를 늘 `false`로 준다. */
export function SuspendedOwnerBadge() {
  return (
    <span className="inline-block rounded-control bg-warning-bg px-3 py-1 text-caption text-warning">
      정지된 회원 · 관리자만 볼 수 있음
    </span>
  );
}

/** 방문자에게는 모두 전체 공개이므로 로그인한 사람에게만 보여 준다. */
export function VisibilityBadge({ visibility }: { visibility: Visibility }) {
  return (
    <span className="inline-block rounded-control bg-tile px-3 py-1 text-caption text-muted">
      {visibilityNames[visibility]}
    </span>
  );
}
