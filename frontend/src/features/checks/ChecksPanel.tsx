import { useRef, useState } from "react";
import { flushSync } from "react-dom";

import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Panel } from "../../components/Panel";
import { type Notice, NoticeRegion } from "../../components/StatusNotice";
import { formatDateTime } from "../../datetime";
import type { Me } from "../auth/session";
import type { BadgeTone } from "../programs/badges";
import type { Program, RepositoryCheck } from "../programs/program";
import { CheckRow } from "./CheckRow";
import { RepositoryProblem } from "./RepositoryProblem";
import { type SiteTarget, useSiteApproval, useSiteApprovalRemoval } from "./site-approval";
import { SiteRow } from "./SiteRow";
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

interface ChecksPanelProps {
  /** 이 프로그램을 고칠 수 있는 사람 */
  viewer: Pick<Me, "id" | "role">;
  program: Program;
}

/**
 * 상세의 `자동 확인` (6단계 UX 스펙 4.2, 5.1, 5.3). 볼 수 있는 사람에게만 서버가 값을 준다.
 * 사내 주소의 허용은 관리자만 한다.
 */
export function ChecksPanel({ viewer, program }: ChecksPanelProps) {
  const { repository_check: repository, site_check: site } = program;
  const isAdmin = viewer.role === "admin";
  const [notice, setNotice] = useState<Notice>();
  /** 창에 보인 값. 묻는 사이에 상세가 바뀌어도 보인 것을 그대로 보낸다. */
  const [asking, setAsking] = useState<SiteTarget>();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  const allowRef = useRef<HTMLButtonElement>(null);
  const allowing = useSiteApproval(viewer.id, program);
  const removal = useSiteApprovalRemoval(viewer.id, program.id);

  function ask(target: SiteTarget) {
    allowing.reset();
    setNotice(undefined);
    setAsking(target);
  }

  function allow(target: SiteTarget) {
    allowing.mutate(target, {
      onSuccess: ({ approved }) => {
        // 대화 상자가 닫혀야 뒤쪽이 초점을 받을 수 있다.
        flushSync(() => {
          setAsking(undefined);
          setNotice(
            approved
              ? { message: "점검을 허용했습니다." }
              : {
                  message: "그사이 주소나 IP가 바뀌었습니다. 바뀐 값을 확인해 주세요.",
                  tone: "info",
                },
          );
        });
        (approved ? headingRef : noticeRef).current?.focus();
      },
    });
  }

  function remove() {
    setNotice(undefined);
    removal.mutate(undefined, {
      onSuccess: () => {
        setNotice({ message: "허용을 취소했습니다." });
        headingRef.current?.focus();
      },
    });
  }

  // 그사이 점검할 것이 없어졌어도 결과는 알린다.
  if (!repository && !site && !notice && !asking) return null;
  return (
    <Panel
      title="자동 확인"
      description="소유자와 관리자에게만 보입니다."
      headingRef={headingRef}
    >
      <div>
        {isAdmin && (
          <div className={notice && "mb-4"}>
            <NoticeRegion ref={noticeRef} notice={notice} />
          </div>
        )}
        {(site || repository) && (
          <dl className="flex flex-col divide-y divide-line">
            {site && (
              <SiteRow
                check={site}
                status={program.status}
                approval={
                  isAdmin
                    ? {
                        allowRef,
                        onAllow: ask,
                        onRemove: remove,
                        removing: removal.isPending,
                        failure: removal.failure,
                      }
                    : undefined
                }
              />
            )}
            {repository && (
              <RepositoryRow memberId={viewer.id} check={repository} program={program} />
            )}
          </dl>
        )}
      </div>
      {asking && (
        <ConfirmDialog
          title="이 사내 주소를 점검할까요?"
          description={
            <div className="flex flex-col gap-3">
              <p>
                주소 <span className="font-mono break-all">{asking.website_url}</span>
              </p>
              <p>
                IP <span className="font-mono break-all">{asking.ip}</span>
              </p>
              <p>
                이 주소로 서버가 10분마다 요청을 보냅니다. 열기만 해도 동작하는 주소(재부팅, 삭제
                등)는 허용하지 마세요. 이 IP로만 연결하며, 주소를 바꾸거나 이름이 더는 이 IP를
                가리키지 않으면 다시 허용해야 합니다.
              </p>
            </div>
          }
          confirmLabel="점검 허용"
          confirmVariant="primary"
          pendingLabel="허용하는 중…"
          pending={allowing.isPending}
          failure={allowing.failure}
          onConfirm={() => allow(asking)}
          onCancel={() => {
            flushSync(() => setAsking(undefined));
            (allowRef.current ?? headingRef.current)?.focus();
          }}
        />
      )}
    </Panel>
  );
}
