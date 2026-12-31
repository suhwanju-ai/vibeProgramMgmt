import type { ReactNode } from "react";

import { Panel } from "../../components/Panel";
import { formatDateTime } from "../../datetime";
import { Badge, type BadgeTone } from "../programs/badges";
import type { Program, RepositoryCheck } from "../programs/program";
import { RepositoryProblem } from "./RepositoryProblem";
import { UrlConfirmation } from "./UrlConfirmation";

const repositoryBadges: Record<RepositoryCheck["state"], { badge: string; tone: BadgeTone }> = {
  unchanged: { badge: "변경 없음", tone: "success" },
  changed: { badge: "변경됨", tone: "info" },
  pending: { badge: "확인 전", tone: "tile" },
  unavailable: { badge: "확인하지 못함", tone: "warning" },
  off: { badge: "확인 안 함", tone: "tile" },
};

function describeRepository(state: RepositoryCheck["state"], status: Program["status"]) {
  switch (state) {
    case "pending":
      // 새로 등록하면 하루 뒤에, 주소를 바꾸면 바로 확인한다. 응답으로는 가릴 수 없어 때를 약속하지 않는다.
      return "아직 확인하지 않았습니다. 하루에 한 번 확인합니다.";
    case "off":
      return status === "stopped"
        ? "중단한 프로그램은 확인하지 않습니다."
        : "지금은 확인하지 않습니다.";
    default:
      return null;
  }
}

interface RepositoryRowProps {
  memberId: string;
  check: RepositoryCheck;
  program: Program;
}

function RepositoryRow({ memberId, check, program }: RepositoryRowProps) {
  const { state, checked_at } = check;
  const description = describeRepository(state, program.status);
  const showsTime = state === "unchanged" || state === "changed" || state === "unavailable";
  return (
    <CheckRow name="GitHub 저장소" {...repositoryBadges[state]}>
      {description && <p>{description}</p>}
      {state === "unavailable" && <RepositoryProblem check={check} isOwner={program.is_owner} />}
      {/* 바뀌었을 때의 이유와 버튼은 `확인할 일`에 있다. */}
      {state !== "changed" && <UrlConfirmation memberId={memberId} program={program} />}
      {showsTime && checked_at && (
        <p className="text-caption text-muted">{formatDateTime(checked_at)}에 확인</p>
      )}
    </CheckRow>
  );
}

interface CheckRowProps {
  /** 무엇을 확인하는지 */
  name: string;
  /** 상태의 이름 */
  badge: string;
  tone: BadgeTone;
  children: ReactNode;
}

function CheckRow({ name, badge, tone, children }: CheckRowProps) {
  return (
    <div className="py-2.5 first:pt-0 last:pb-0">
      <dt className="text-caption text-muted">{name}</dt>
      <dd className="mt-1 flex flex-col items-start gap-1.5">
        <Badge tone={tone}>{badge}</Badge>
        {children}
      </dd>
    </div>
  );
}

/** 상세의 `자동 확인` (6단계 UX 스펙 4.2). 볼 수 있는 사람에게만 서버가 값을 준다. */
export function ChecksPanel({ memberId, program }: { memberId: string; program: Program }) {
  const { repository_check: repository } = program;
  if (!repository) return null;
  return (
    <Panel title="자동 확인" description="소유자와 관리자에게만 보입니다.">
      <dl className="flex flex-col divide-y divide-line">
        <RepositoryRow memberId={memberId} check={repository} program={program} />
      </dl>
    </Panel>
  );
}
