import type { Ref } from "react";

import { buttonClass } from "../../components/button-class";
import { InlineAlert } from "../../components/InlineAlert";
import { formatDateTime } from "../../datetime";
import type { BadgeTone } from "../programs/badges";
import type { ProgramStatus, SiteCheck } from "../programs/program";
import { CheckRow } from "./CheckRow";
import { isInternalBlocked, type SiteTarget } from "./site-approval";

const siteBadges: Record<SiteCheck["state"], { badge: string; tone: BadgeTone }> = {
  up: { badge: "정상", tone: "success" },
  down: { badge: "장애", tone: "danger" },
  pending: { badge: "점검 전", tone: "tile" },
  blocked: { badge: "점검 안 함", tone: "warning" },
  off: { badge: "점검 안 함", tone: "tile" },
};

function describeSite(
  { state, http_status, message }: SiteCheck,
  status: ProgramStatus,
): string | null {
  switch (state) {
    case "up":
      return http_status !== null && http_status >= 300 && http_status < 400
        ? "다른 주소로 옮겨지는 주소입니다. 옮겨 간 곳은 점검하지 않으니 마지막 주소를 등록해 주세요."
        : null;
    case "down":
      // 이유는 `확인할 일`에 있다.
      return null;
    case "pending":
      return "곧 점검합니다. 결과는 이 화면을 다시 열면 보입니다.";
    case "blocked":
      return message;
    case "off":
      return status === "operating"
        ? "지금은 점검하지 않습니다."
        : "'운영 중'일 때만 점검합니다.";
  }
}

interface SiteRowProps {
  check: SiteCheck;
  status: ProgramStatus;
  /** 관리자에게만 준다. 없으면 사내 IP와 버튼을 그리지 않는다. */
  approval?: {
    allowRef: Ref<HTMLButtonElement>;
    /** 허용할지 묻는다. */
    onAllow: (target: SiteTarget) => void;
    onRemove: () => void;
    removing: boolean;
    failure: { key: number; error: unknown } | undefined;
  };
}

/** `자동 확인`의 웹사이트 접속 (6단계 UX 스펙 5.1, 5.3) */
export function SiteRow({ check, status, approval }: SiteRowProps) {
  const { state, checked_at } = check;
  const target = approval && check.approval;
  const canAllow = target && isInternalBlocked(check);
  const isAllowed = approval && target?.approved && !canAllow;
  const description = canAllow
    ? // 서버의 문구는 관리자에게 요청하라는 말이다.
      "사내 주소라 점검하지 않습니다. 확인한 뒤 허용할 수 있습니다."
    : describeSite(check, status);
  return (
    <CheckRow name="웹사이트 접속" {...siteBadges[state]}>
      {description && <p>{description}</p>}
      {(state === "up" || state === "down") && checked_at && (
        <p className="text-caption text-muted">{formatDateTime(checked_at)}에 점검</p>
      )}
      {canAllow && (
        <>
          <p className="max-w-full break-all">
            IP <span className="font-mono">{target.ip}</span>
          </p>
          <button
            ref={approval.allowRef}
            type="button"
            className={buttonClass("secondary")}
            onClick={() => approval.onAllow(target)}
          >
            이 주소 점검 허용
          </button>
        </>
      )}
      {isAllowed && (
        <>
          <p className="max-w-full break-words">
            사내 주소 점검 허용됨 · <span className="font-mono break-all">{target.ip}</span>
          </p>
          <button
            type="button"
            aria-disabled={approval.removing}
            className={`${buttonClass("secondary")} aria-disabled:cursor-default aria-disabled:opacity-70`}
            onClick={() => {
              if (!approval.removing) approval.onRemove();
            }}
          >
            {approval.removing ? "취소하는 중…" : "허용 취소"}
          </button>
          <p role="status" className="sr-only">
            {approval.removing && "취소하는 중…"}
          </p>
          {approval.failure && (
            <InlineAlert key={approval.failure.key} error={approval.failure.error} />
          )}
        </>
      )}
    </CheckRow>
  );
}
