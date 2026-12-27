import { type ReactNode, useId } from "react";

import { describeError, describeRetryTime, isOutcomeUnknown } from "../../api/errors";
import { buttonClass, textLinkClass } from "../../components/button-class";
import { Panel } from "../../components/Panel";
import { useSession } from "../auth/session";
import { type FillReport, listLabels } from "./fill";
import { ImportFailure } from "./ImportFailure";
import type { ActiveStatus, ImportJob } from "./import-job";
import { NewTabLink } from "./NewTabLink";
import type { ImportView, ProgramImport } from "./use-import";

const statusTexts: Record<ActiveStatus, string> = {
  queued: "순서를 기다리는 중",
  fetching: "저장소 읽는 중",
  summarizing: "정리하는 중",
};
const CONSENT_MESSAGE =
  "동의가 필요합니다. 비공개 저장소의 내용을 보내기 전에 확인해 주세요.";
const CONSENTING_MESSAGE = "동의를 보내는 중…";
const sentMaterials = [
  "README",
  "폴더 구조",
  "의존성 파일 (package.json 등 3개까지)",
  "저장소 설명",
];
const FILLED_MESSAGE = "초안을 채웠습니다. 내용을 확인한 뒤 등록해 주세요.";
const CANCELLED_MESSAGE =
  "자동 정리가 취소되었습니다. 새로 시작한 정리가 있으면 그쪽을 확인해 주세요.";

const progressText = (view: Extract<ImportView, { kind: "starting" | "working" }>) => {
  if (view.kind === "starting") return "자동 정리를 시작하는 중";
  return view.status ? statusTexts[view.status] : "자동 정리 상태를 확인하는 중";
};
const otherText = ({ githubUrl, finished }: Extract<ImportView, { kind: "other" }>) =>
  finished
    ? "앞선 정리가 끝났습니다. '자동 정리'를 다시 눌러 주세요."
    : `앞서 시작한 ${githubUrl} 정리가 아직 끝나지 않았습니다. 한 번에 하나씩만 할 수 있습니다.`;

/** 단계가 바뀔 때 한 번 읽어 줄 말 */
function announce(view: ImportView): string {
  switch (view.kind) {
    case "idle":
      return "";
    case "notice":
    case "limit":
    case "consentRejected":
      return view.message;
    case "starting":
    case "working":
      return progressText(view);
    case "startError":
      return describeError(view.error).message;
    case "other":
      return otherText(view);
    case "consent":
      if (view.sending) return CONSENTING_MESSAGE;
      return view.error ? describeError(view.error).message : CONSENT_MESSAGE;
    case "filled":
      return view.job.status === "partial" ? (view.job.message ?? "") : FILLED_MESSAGE;
    case "failed":
      return view.job.status === "cancelled"
        ? CANCELLED_MESSAGE
        : `자동 정리를 하지 못했습니다. ${view.job.message ?? ""}`;
  }
}

const tones = {
  info: "border-info bg-info-bg text-info",
  success: "border-success bg-success-bg text-success",
  warning: "border-warning bg-warning-bg text-warning",
  danger: "border-danger bg-danger-bg text-danger",
};

function Notice({ tone, children }: { tone: keyof typeof tones; children: ReactNode }) {
  return (
    <div className={`flex flex-col gap-3 rounded-control border p-4 ${tones[tone]}`}>
      {children}
    </div>
  );
}

const steps = [
  { status: "fetching", label: "저장소 읽기" },
  { status: "summarizing", label: "정리하기" },
] as const;

function Progress({ status }: { status: ActiveStatus | undefined }) {
  const current = steps.findIndex((step) => step.status === status);
  return (
    <ol className="flex flex-col gap-1">
      {steps.map(({ label }, index) => (
        <li
          key={label}
          aria-current={index === current ? "step" : undefined}
          className={index === current ? "text-label" : "text-muted"}
        >
          {index + 1} {label}
          {index === current && " (진행 중)"}
          {index < current && " (끝남)"}
        </li>
      ))}
    </ol>
  );
}

function Report({ report }: { report: FillReport }) {
  const lines = [
    ["채운 항목", report.filled],
    ["이미 입력해 그대로 둔 항목", report.kept],
    ["저장소에서 확인하지 못해 비워 둔 항목", report.empty],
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
  const session = useSession();
  const isAdmin = session.status === "member" && session.me.role === "admin";
  return (
    <>
      <p>{job.message}</p>
      {report.filled.includes("summary") && (
        <p>한 줄 소개는 저장소의 설명을 그대로 옮긴 것입니다.</p>
      )}
      {isAdmin && job.error_code?.startsWith("MODELDOCK_") && (
        <NewTabLink to="/admin/integrations">연동과 한도 설정 열기</NewTabLink>
      )}
    </>
  );
}

function Consent({
  view,
  importer: { agree, decline },
}: {
  view: Extract<ImportView, { kind: "consent" }>;
  importer: ProgramImport;
}) {
  const { job, sending, error } = view;
  const buttonState = "aria-disabled:cursor-default aria-disabled:opacity-70";
  return (
    <Notice tone="warning">
      <h3 className="text-heading">비공개 저장소입니다. 내용을 보내도 될까요?</h3>
      <p>{job.github_url}</p>
      <p>동의하면 아래 자료를 읽어 관리자가 설정한 ModelDock 서버로 보냅니다.</p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        {sentMaterials.map((material) => (
          <li key={material}>{material}</li>
        ))}
      </ul>
      <p>포털은 저장소 원문을 저장하지 않고, 정리한 초안만 보관합니다.</p>
      <p>동의하기 전에는 이 저장소의 내용을 더 읽거나 보내지 않습니다.</p>
      <p>이 동의는 이번 정리에만 적용됩니다.</p>
      {error !== null && !sending && <ErrorNotice error={error} />}
      <div className="flex flex-col gap-3 md:flex-row">
        <button
          type="button"
          aria-disabled={sending}
          className={`${buttonClass("primary")} ${buttonState}`}
          onClick={agree}
        >
          {sending ? CONSENTING_MESSAGE : "동의하고 정리하기"}
        </button>
        <button
          type="button"
          aria-disabled={sending}
          className={`${buttonClass("secondary")} ${buttonState}`}
          onClick={decline}
        >
          동의하지 않고 직접 입력
        </button>
      </div>
    </Notice>
  );
}

function ErrorNotice({ error, children }: { error: unknown; children?: ReactNode }) {
  const { message, requestId } = describeError(error);
  const retryTime = describeRetryTime(error, new Date());
  return (
    <Notice tone="danger">
      <p>
        {message}
        {retryTime && ` ${retryTime}`}
      </p>
      {children}
      {requestId && (
        <p className="text-caption">
          오류 번호 <span className="font-mono select-all">{requestId}</span>
        </p>
      )}
    </Notice>
  );
}

function Outcome({ importer }: { importer: ProgramImport }) {
  const { view, quota, unavailable, start, stopWaiting } = importer;
  const costId = useId();
  const showsCost = quota !== undefined && quota.remaining > 0;
  const retryButton = !unavailable && (
    <div className="flex flex-col gap-2 md:flex-row md:items-center md:gap-3">
      <button
        type="button"
        aria-describedby={showsCost ? costId : undefined}
        className={buttonClass("secondary")}
        onClick={start}
      >
        다시 시도
      </button>
      {showsCost && <p id={costId}>오늘 횟수를 1회 더 씁니다.</p>}
    </div>
  );
  switch (view.kind) {
    case "idle":
      return null;
    case "notice":
      return (
        <Notice tone="info">
          <p>{view.message}</p>
        </Notice>
      );
    case "limit":
      return (
        <Notice tone="warning">
          <p>{view.message}</p>
        </Notice>
      );
    case "startError":
      return (
        <ErrorNotice error={view.error}>
          {isOutcomeUnknown(view.error) && (
            <p>다시 눌러 주세요. 이미 시작되었으면 이어서 보여 드립니다.</p>
          )}
        </ErrorNotice>
      );
    case "other":
      return (
        <Notice tone={view.finished ? "info" : "warning"}>
          <p>{otherText(view)}</p>
        </Notice>
      );
    case "starting":
    case "working":
      return (
        <Notice tone="info">
          <p className="flex items-center gap-2 text-label">
            <span
              aria-hidden="true"
              className="size-4 shrink-0 animate-spin rounded-full border-2 border-info border-t-transparent"
            />
            {progressText(view)}
          </p>
          {view.kind === "working" && (
            <>
              <Progress status={view.status} />
              {view.slow && <p>시간이 걸리고 있습니다. 서버에서 계속 정리하고 있습니다.</p>}
              {view.disconnected && (
                <p>
                  연결이 끊겨 상태를 확인하지 못하고 있습니다. 다시 연결되면 이어서 보여
                  드립니다.
                </p>
              )}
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
          )}
        </Notice>
      );
    case "consent":
      return <Consent view={view} importer={importer} />;
    case "consentRejected":
      return (
        <Notice tone="warning">
          <p>{view.message}</p>
          {retryButton}
        </Notice>
      );
    case "filled": {
      const isPartial = view.job.status === "partial";
      return (
        <Notice tone={isPartial ? "warning" : "success"}>
          {isPartial ? (
            <PartialNotes job={view.job} report={view.report} />
          ) : (
            <p>{FILLED_MESSAGE}</p>
          )}
          <Report report={view.report} />
          {isPartial && retryButton}
        </Notice>
      );
    }
    case "failed":
      return view.job.status === "cancelled" ? (
        <Notice tone="warning">
          <p>{CANCELLED_MESSAGE}</p>
          {retryButton}
        </Notice>
      ) : (
        <Notice tone="danger">
          <ImportFailure key={view.job.id} job={view.job} />
          {retryButton}
          <p>아래에 직접 입력해 등록할 수도 있습니다.</p>
        </Notice>
      );
  }
}

/** 시작 버튼과 남은 횟수 (UX 스펙 4.2). 0회여도 0시가 지났을 수 있어 버튼을 막지 않는다. */
function StartRow({ importer }: { importer: ProgramImport }) {
  const { view, quota, unavailable, locked, start } = importer;
  const quotaId = useId();
  if (unavailable) {
    return <p>지금은 자동 정리를 사용할 수 없습니다. 직접 입력해 등록해 주세요.</p>;
  }
  // 진행 중이거나 동의를 기다리는 정리는 이미 횟수를 썼고, 거절된 뒤에는 서버의 문구가 같은 말을 한다.
  const isUsedUp =
    quota?.remaining === 0 && !locked && !["limit", "consent"].includes(view.kind);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-2 md:flex-row md:items-center md:gap-3">
        <button
          type="button"
          aria-disabled={locked}
          aria-describedby={quota && quotaId}
          className={`${buttonClass("secondary")} aria-disabled:cursor-default aria-disabled:opacity-70`}
          onClick={start}
        >
          {locked ? "자동 정리 중…" : "자동 정리"}
        </button>
        {quota && (
          <p id={quotaId}>
            오늘 {quota.limit}회 중 {quota.remaining}회 남음
          </p>
        )}
      </div>
      {isUsedUp && <p>오늘 남은 횟수가 없습니다. 직접 입력해 등록할 수 있습니다.</p>}
    </div>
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
      <Panel title="GitHub로 초안 만들기" headingRef={headingRef}>
        <p className="text-muted">
          저장소를 읽어 빈 항목을 채웁니다. 등록하기 전에는 저장되지 않습니다.
        </p>
        {children}
        <StartRow importer={importer} />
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
export function ImportStatusLine({ importer }: { importer: ProgramImport }) {
  const text = shortStatus(importer.view);
  if (!text) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-4">
      자동 정리: {text}
      <a
        href="#import"
        className={textLinkClass}
        onClick={(event) => {
          event.preventDefault();
          importer.headingRef.current?.focus();
        }}
      >
        자동 정리 보기
      </a>
    </p>
  );
}
