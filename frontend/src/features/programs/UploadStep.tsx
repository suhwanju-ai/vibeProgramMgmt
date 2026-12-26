import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { Link, useNavigate } from "react-router";

import { buttonClass } from "../../components/button-class";
import { PageHeading } from "../../components/PageHeading";
import { Panel } from "../../components/Panel";
import { setPageNotice } from "../../page-notice";
import type { Program } from "./program";
import type { ProgramFilesControl } from "./program-files";
import { UploadAnnouncement, UploadList } from "./UploadList";

interface UploadStepProps {
  memberId: string;
  program: Program;
  control: ProgramFilesControl;
  /** 나갈지 묻는 동안에는 저절로 옮기지 않는다. */
  paused: boolean;
}

/** 등록한 뒤의 올리기 단계 (UX 스펙 8.2). 두 번 등록하지 않게 양식을 대신한다. */
export function UploadStep({ memberId, program, control, paused }: UploadStepProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const leaving = useRef(false);

  const { uploads } = control;
  const done = uploads.filter(({ state }) => state.status === "done").length;
  const settled = !control.isUploading();
  const missing = uploads.length - done;
  const finished = settled && missing === 0 && !paused;

  useEffect(() => {
    if (!finished || leaving.current) return;
    leaving.current = true;
    setPageNotice(queryClient, {
      memberId,
      message:
        done > 0
          ? `프로그램을 등록하고 파일 ${done}개를 올렸습니다.`
          : "프로그램을 등록했습니다.",
    });
    void navigate(`/programs/${program.id}`, { replace: true });
  }, [finished, done, memberId, program.id, navigate, queryClient]);

  return (
    <div className="flex max-w-settings flex-col gap-6">
      <div className="flex flex-col gap-2">
        <PageHeading ref={headingRef} screenName="프로그램을 등록했습니다" focusOnMount>
          프로그램을 등록했습니다
        </PageHeading>
        <p>
          {settled && missing > 0
            ? `파일 ${missing}개를 올리지 못했습니다. 프로그램은 등록되었습니다.`
            : `파일 ${uploads.length}개를 올리는 중입니다. 다 올릴 때까지 이 화면을 닫지 마세요.`}
        </p>
      </div>
      <Panel title="파일">
        <UploadList
          uploads={uploads}
          control={control}
          onRemoved={() => headingRef.current?.focus()}
        />
      </Panel>
      {settled && missing > 0 && (
        <div className="flex flex-col gap-3 md:flex-row">
          <Link to={`/programs/${program.id}`} replace className={buttonClass("primary")}>
            프로그램 보기
          </Link>
          <Link
            to={`/programs/${program.id}/edit`}
            replace
            className={buttonClass("secondary")}
          >
            수정 화면으로
          </Link>
        </div>
      )}
      <UploadAnnouncement control={control} />
    </div>
  );
}
