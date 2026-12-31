import type { ReactNode } from "react";
import { Link, useNavigate } from "react-router";

import { ApiError } from "../../api/errors";
import { textLinkClass } from "../../components/button-class";
import { Panel } from "../../components/Panel";
import { describeLostProgram, type Program } from "../programs/program";
import {
  announcePending,
  type ImportTexts,
  IntegrationsLink,
  Notice,
  PendingOutcome,
  RetryButton,
  StartRow,
} from "./ImportOutcome";
import type { ImportJobControl, ImportJobView } from "./use-import-job";

const texts: ImportTexts = {
  start: "정리 시작",
  starting: "정리하는 중…",
  restart: "'정리 시작'을 다시 눌러 주세요.",
  decline: "동의하지 않고 돌아가기",
  usedUp: "오늘 남은 횟수가 없습니다. 수정 화면에서 직접 고칠 수 있습니다.",
  unavailable: "지금은 자동 정리를 사용할 수 없습니다. 수정 화면에서 직접 고쳐 주세요.",
};

/** 저장된 주소의 문제. 이 화면에는 주소 입력란이 없다. */
const findAddressProblem = (error: unknown) =>
  error instanceof ApiError ? error.fields.github_url : undefined;

function describeStartError(error: unknown): unknown {
  const message = findAddressProblem(error);
  if (!message) return describeLostProgram(error);
  return new ApiError({ status: 422, code: "VALIDATION_ERROR", message });
}

/** 결과가 나와 `다시 시도`를 따로 두거나 비교를 보여 주는 동안에는 시작 버튼을 두지 않는다. */
const kindsWithoutStart: ImportJobView["kind"][] = [
  "consent",
  "consentRejected",
  "failed",
  "done",
];

/** 다시 정리 화면의 시작과 진행 (UX 스펙 7.1) */
export function ReimportPanel({
  program,
  importer,
  blocked,
  onStart,
}: {
  program: Program;
  importer: ImportJobControl;
  /** 다른 정리가 진행 중이라 지금 시작할 수 없는 까닭 */
  blocked: string | undefined;
  onStart: () => void;
}) {
  const navigate = useNavigate();
  const { quota, unavailable, headingRef, panelProps } = importer;
  const programPath = `/programs/${program.id}`;
  const view: ImportJobView =
    importer.view.kind === "startError"
      ? { kind: "startError", error: describeStartError(importer.view.error) }
      : importer.view;
  const hidesStart = kindsWithoutStart.includes(view.kind);

  let outcome: ReactNode;
  let announcement: string;
  if (view.kind === "done") {
    const { job } = view;
    const isPartial = job.status === "partial";
    // 끝나면 초점이 비교로 옮겨져 제목이 읽힌다. 거기에 없는 말만 읽어 준다.
    announcement = isPartial ? (job.message ?? "") : "";
    outcome = isPartial ? (
      <Notice tone="warning">
        <p>{job.message}</p>
        <p>한 줄 소개, 기술 스택, 태그는 GitHub의 정보를 그대로 옮긴 것입니다.</p>
        <IntegrationsLink job={job} />
        <RetryButton importer={importer} onRetry={onStart} />
      </Notice>
    ) : (
      <Notice tone="success">
        <p>저장소를 다시 읽었습니다. 아래에서 지금 내용과 비교해 주세요.</p>
      </Notice>
    );
  } else {
    announcement = announcePending(view, texts);
    outcome = (
      <PendingOutcome
        view={view}
        importer={importer}
        texts={texts}
        onStart={onStart}
        onDecline={() => {
          if (!importer.isBusy()) void navigate(programPath);
        }}
        waiting={<p>정리하는 동안 이 화면에 머물러 주세요.</p>}
        startErrorNote={
          importer.view.kind === "startError" &&
          findAddressProblem(importer.view.error) && (
            <div>
              <Link to={`${programPath}/edit`} className={textLinkClass}>
                수정 화면으로
              </Link>
            </div>
          )
        }
      />
    );
  }

  return (
    <div {...panelProps} className="max-w-settings">
      <Panel title="자동 정리" headingRef={headingRef}>
        <div className="flex flex-col gap-2 text-muted">
          <p>저장소를 다시 읽어 지금 내용과 비교합니다. 고른 항목만 바뀝니다.</p>
          {!program.is_owner && (
            <p>관리자 본인의 GitHub 토큰으로 읽습니다. 소유자의 토큰은 쓰지 않습니다.</p>
          )}
        </div>
        {(!hidesStart || unavailable) && (
          <StartRow importer={importer} texts={texts} onStart={onStart} blocked={blocked} />
        )}
        {hidesStart && !unavailable && quota && (
          <p>
            오늘 {quota.limit}회 중 {quota.remaining}회 남음
          </p>
        )}
        {/* 보이는 글과 따로 두어 단계가 바뀔 때만 한 번 읽히게 한다. */}
        <p role="status" className="sr-only">
          {announcement}
        </p>
        {outcome}
      </Panel>
    </div>
  );
}
