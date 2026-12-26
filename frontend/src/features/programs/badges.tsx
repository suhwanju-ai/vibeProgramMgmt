import { type ProgramStatus, statusNames, type Visibility, visibilityNames } from "./program";

const statusClasses: Record<ProgramStatus, string> = {
  developing: "bg-info-bg text-info",
  operating: "bg-success-bg text-success",
  stopped: "bg-warning-bg text-warning",
};

export function StatusBadge({ status }: { status: ProgramStatus }) {
  return (
    <span className={`rounded-control px-3 py-1 text-label ${statusClasses[status]}`}>
      {statusNames[status]}
    </span>
  );
}

/** 방문자에게는 모두 전체 공개이므로 로그인한 사람에게만 보여 준다. */
export function VisibilityBadge({ visibility }: { visibility: Visibility }) {
  return (
    <span className="rounded-control border border-line-strong px-3 py-1 text-label">
      {visibilityNames[visibility]}
    </span>
  );
}
