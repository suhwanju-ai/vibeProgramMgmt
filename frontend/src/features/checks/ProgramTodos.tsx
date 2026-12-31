import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";

import { buttonClass } from "../../components/button-class";
import { InlineAlert } from "../../components/InlineAlert";
import { Panel } from "../../components/Panel";
import { type Notice, StatusNotice } from "../../components/StatusNotice";
import { formatDateTime } from "../../datetime";
import type { Program } from "../programs/program";
import { DismissButton } from "./DismissButton";
import { DISMISSED_MESSAGE, useDismissal } from "./repository-check";
import { RepositoryProblem } from "./RepositoryProblem";
import { UrlConfirmation } from "./UrlConfirmation";

/**
 * 상세 맨 위의 `확인할 일` (6단계 UX 스펙 4.1). 할 일이 있을 때만 보인다. 고칠 수 있는 사람에게만 둔다.
 * 마지막 일을 넘겨도 결과를 알려야 하므로 할 일이 없을 때도 이 컴포넌트는 남긴다.
 */
export function ProgramTodos({ memberId, program }: { memberId: string; program: Program }) {
  const { repository_check: check, site_check: site } = program;
  const isDown = site?.state === "down";
  const isChanged = check?.state === "changed";
  const [notice, setNotice] = useState<Notice>();
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const dismissal = useDismissal(memberId, program.id);

  // 누른 버튼이 사라졌거나 내용이 바뀌었으므로 결과로 옮긴다.
  useEffect(() => {
    if (notice) noticeRef.current?.focus();
  }, [notice]);

  function dismiss(changedAt: string) {
    setNotice(undefined);
    dismissal.dismiss(changedAt, (result) =>
      setNotice(
        result?.state === "changed"
          ? {
              message: "그사이 저장소가 또 바뀌었습니다. 확인한 뒤 다시 눌러 주세요.",
              tone: "info",
            }
          : { message: DISMISSED_MESSAGE },
      ),
    );
  }

  return (
    <>
      {notice && (
        <StatusNotice ref={noticeRef} tone={notice.tone}>
          {notice.message}
        </StatusNotice>
      )}
      {(isDown || isChanged) && (
        <Panel title="확인할 일" description="소유자와 관리자에게만 보입니다.">
          {isDown && (
            <div className="flex flex-col gap-3 rounded-control border border-danger bg-danger-bg p-4">
              <h3 className="text-label text-danger">접속 장애</h3>
              <p>{site.message}</p>
              <p className="text-caption text-muted">{formatDateTime(site.since)}부터</p>
              <p>
                포털 서버에서 점검한 결과라 내 기기에서는 열릴 수도 있습니다. 다시 열리면 저절로
                사라집니다.
              </p>
            </div>
          )}
          {isChanged && (
            <div className="flex flex-col gap-3 rounded-control border border-info bg-info-bg p-4">
              <h3 className="text-label text-info">저장소 변경됨</h3>
              <p>
                GitHub 저장소에 새 커밋이 있습니다. 프로그램 정보는 그대로입니다. 다시 정리하면 바꿀
                항목을 고를 수 있습니다.
              </p>
              <RepositoryProblem
                check={check}
                isOwner={program.is_owner}
                prefix="마지막 확인은 실패했습니다. "
              />
              <UrlConfirmation memberId={memberId} program={program} />
              {check.checked_at && (
                <p className="text-caption text-muted">{formatDateTime(check.checked_at)}에 확인</p>
              )}
              <div className="flex flex-col gap-3 md:flex-row md:flex-wrap md:items-center">
                <Link to={`/programs/${program.id}/reimport`} className={buttonClass("primary")}>
                  다시 정리
                </Link>
                {program.is_owner ? (
                  <DismissButton
                    dismissal={dismissal}
                    variant="secondary"
                    onClick={() => dismiss(check.changed_at)}
                  />
                ) : (
                  <p>소유자에게도 알림이 표시됩니다.</p>
                )}
              </div>
              {dismissal.failure && (
                <InlineAlert key={dismissal.failure.key} error={dismissal.failure.error} />
              )}
            </div>
          )}
        </Panel>
      )}
    </>
  );
}
