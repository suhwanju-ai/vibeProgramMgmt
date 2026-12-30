import type { ReactNode, RefObject } from "react";

import { buttonClass, textLinkClass } from "../../components/button-class";
import { Panel } from "../../components/Panel";
import { type FillReport, listLabels } from "./fill";
import type { ImportJob } from "./import-job";
import {
  announcePending,
  draftBoxClass,
  type ImportTexts,
  IntegrationsLink,
  Notice,
  PendingOutcome,
  progressText,
  RetryButton,
  StartRow,
} from "./ImportOutcome";
import type { ImportView, ProgramImport } from "./use-import";

const FILLED_MESSAGE = "초안을 채웠습니다. 내용을 확인한 뒤 등록해 주세요.";
const texts: ImportTexts = {
  start: "자동 정리",
  starting: "자동 정리 중…",
  restart: "'자동 정리'를 다시 눌러 주세요.",
  decline: "동의하지 않고 직접 입력",
  usedUp: "오늘 남은 횟수가 없습니다. 직접 입력해 등록할 수 있습니다.",
  unavailable: "지금은 자동 정리를 사용할 수 없습니다. 직접 입력해 등록해 주세요.",
};

/** 단계가 바뀔 때 한 번 읽어 줄 말 */
function announce(view: ImportView): string {
  if (view.kind !== "filled") return announcePending(view, texts);
  return view.job.status === "partial" ? (view.job.message ?? "") : FILLED_MESSAGE;
}

export function Report({ report, source }: { report: FillReport; source: string }) {
  const lines = [
    ["채운 항목", report.filled],
    ["이미 입력해 그대로 둔 항목", report.kept],
    [`${source}에서 확인하지 못해 비워 둔 항목`, report.empty],
    ["직접 정할 항목", report.undecided],
  ] as const;
  return (
    <ul className="flex flex-col gap-1">
      {lines.map(
        ([label, keys]) =>
          keys.length > 0 && (
            <li key={label}>
              {label}: {listLabels([...keys])}
            </li>
          ),
      )}
    </ul>
  );
}

function PartialNotes({ job, report }: { job: ImportJob; report: FillReport }) {
  return (
    <>
      <p>{job.message}</p>
      {report.filled.includes("summary") && (
        <p>한 줄 소개는 저장소의 설명을 그대로 옮긴 것입니다.</p>
      )}
      <IntegrationsLink job={job} />
    </>
  );
}

function Outcome({ importer }: { importer: ProgramImport }) {
  const { view, start, decline, stopWaiting } = importer;
  if (view.kind === "filled") {
    const isPartial = view.job.status === "partial";
    return (
      <Notice tone={isPartial ? "warning" : "success"}>
        {isPartial ? (
          <PartialNotes job={view.job} report={view.report} />
        ) : (
          <p>{FILLED_MESSAGE}</p>
        )}
        <Report report={view.report} source="저장소" />
        {isPartial && <RetryButton importer={importer} onRetry={start} />}
      </Notice>
    );
  }
  return (
    <PendingOutcome
      view={view}
      importer={importer}
      texts={texts}
      onStart={start}
      onDecline={decline}
      waiting={
        <>
          <p>
            기다리는 동안 다른 항목을 입력할 수 있습니다. 먼저 등록하면 정리 결과는 쓰지
            않습니다.
          </p>
          <div>
            <button type="button" className={buttonClass("secondary")} onClick={stopWaiting}>
              결과를 기다리지 않기
            </button>
          </div>
        </>
      }
      failureNote={<p>아래에 직접 입력해 등록할 수도 있습니다.</p>}
    />
  );
}

interface ImportPanelProps {
  importer: ProgramImport;
  /** GitHub 주소 입력란 */
  children: ReactNode;
}

/** 등록 화면 맨 위의 자동 정리 영역 (UX 스펙 4장) */
export function ImportPanel({ importer, children }: ImportPanelProps) {
  const { view, headingRef, panelProps } = importer;
  return (
    <div {...panelProps}>
      <Panel
        title="GitHub로 초안 만들기"
        description="저장소를 읽어 빈 항목을 채웁니다. 등록하기 전에는 저장되지 않습니다."
        headingRef={headingRef}
      >
        <div className={draftBoxClass}>
          <StartRow
            importer={importer}
            texts={texts}
            onStart={importer.start}
            blocked={
              importer.readme.waiting
                ? "README.md를 정리하고 있습니다. 끝난 뒤에 시작할 수 있습니다."
                : undefined
            }
          >
            {children}
          </StartRow>
        </div>
        {/* 보이는 글과 따로 두어 단계가 바뀔 때만 한 번 읽히게 한다. */}
        <p role="status" className="sr-only">
          {announce(view)}
        </p>
        <Outcome importer={importer} />
      </Panel>
    </div>
  );
}

function shortStatus(view: ImportView): string | undefined {
  switch (view.kind) {
    case "idle":
    case "notice":
      return undefined;
    case "starting":
    case "working":
      return progressText(view);
    case "filled":
      return "초안을 채웠습니다";
    default:
      return "확인이 필요합니다";
  }
}

/** 아래쪽을 입력하는 사람도 알 수 있게 등록 버튼 위에 둔다. 두 번 읽히지 않게 `aria-live`는 쓰지 않는다. */
export function StatusLine({
  label,
  text,
  headingRef,
}: {
  label: string;
  text: string | undefined;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  if (!text) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-4">
      {label}: {text}
      <a
        href="#import"
        className={textLinkClass}
        onClick={(event) => {
          event.preventDefault();
          headingRef.current?.focus();
        }}
      >
        {label} 보기
      </a>
    </p>
  );
}

export function ImportStatusLine({ importer }: { importer: ProgramImport }) {
  return (
    <StatusLine
      label="자동 정리"
      text={shortStatus(importer.view)}
      headingRef={importer.headingRef}
    />
  );
}
