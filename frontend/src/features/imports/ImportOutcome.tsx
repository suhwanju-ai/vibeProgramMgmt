import { type ReactNode, useId } from "react";

import { describeError, describeRetryTime, isOutcomeUnknown } from "../../api/errors";
import { buttonClass } from "../../components/button-class";
import { Icon } from "../../components/Icon";
import { useSession } from "../auth/session";
import { ImportFailure } from "./ImportFailure";
import type { ActiveStatus, ImportJob } from "./import-job";
import { NewTabLink } from "./NewTabLink";
import type { ImportJobControl, ImportJobView } from "./use-import-job";

/** 결과가 나오기까지의 상태. 끝난 결과는 화면마다 따로 보여 준다. */
export type PendingView = Exclude<ImportJobView, { kind: "done" }>;

/** 화면마다 다른 말 */
export interface ImportTexts {
  start: string;
  /** 정리하는 동안 시작 버튼의 글자 */
  starting: string;
  /** 앞선 정리가 끝난 뒤의 안내 */
  restart: string;
  /** 동의하지 않는 버튼 */
  decline: string;
  usedUp: string;
  unavailable: string;
}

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
const CANCELLED_MESSAGE =
  "자동 정리가 취소되었습니다. 새로 시작한 정리가 있으면 그쪽을 확인해 주세요.";

export const progressText = (
  view: Extract<ImportJobView, { kind: "starting" | "working" }>,
) => {
  if (view.kind === "starting") return "자동 정리를 시작하는 중";
  return view.status ? statusTexts[view.status] : "자동 정리 상태를 확인하는 중";
};
const otherText = (
  { job, finished }: Extract<ImportJobView, { kind: "other" }>,
  { restart }: ImportTexts,
) =>
  finished
    ? `앞선 정리가 끝났습니다. ${restart}`
    : `앞서 시작한 ${job.github_url} 정리가 아직 끝나지 않았습니다. 한 번에 하나씩만 할 수 있습니다.`;

/** 단계가 바뀔 때 한 번 읽어 줄 말 */
export function announcePending(view: PendingView, texts: ImportTexts): string {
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
      return otherText(view, texts);
    case "consent":
      if (view.sending) return CONSENTING_MESSAGE;
      return view.error ? describeError(view.error).message : CONSENT_MESSAGE;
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

export function Notice({ tone, children }: { tone: keyof typeof tones; children: ReactNode }) {
  return (
    <div className={`flex flex-col gap-3 rounded-control border p-4 ${tones[tone]}`}>
      {children}
    </div>
  );
}

export function ProgressLine({ text }: { text: string }) {
  return (
    <p className="flex items-center gap-2 text-label">
      <span
        aria-hidden="true"
        className="size-4 shrink-0 animate-spin rounded-full border-2 border-info border-t-transparent"
      />
      {text}
    </p>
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

/** 관리자에게만 ModelDock 설정으로 가는 길을 보여 준다 (UX 스펙 5.2). */
export function IntegrationsLink({ job }: { job: Pick<ImportJob, "error_code"> }) {
  const session = useSession();
  const isAdmin = session.status === "member" && session.me.role === "admin";
  return (
    isAdmin &&
    job.error_code?.startsWith("MODELDOCK_") && (
      <NewTabLink to="/admin/integrations">연동과 한도 설정 열기</NewTabLink>
    )
  );
}

function Consent({
  view,
  declineLabel,
  onAgree,
  onDecline,
}: {
  view: Extract<ImportJobView, { kind: "consent" }>;
  declineLabel: string;
  onAgree: () => void;
  onDecline: () => void;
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
          onClick={onAgree}
        >
          {sending ? CONSENTING_MESSAGE : "동의하고 정리하기"}
        </button>
        <button
          type="button"
          aria-disabled={sending}
          className={`${buttonClass("secondary")} ${buttonState}`}
          onClick={onDecline}
        >
          {declineLabel}
        </button>
      </div>
    </Notice>
  );
}

export function ErrorNotice({ error, children }: { error: unknown; children?: ReactNode }) {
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

interface RetryButtonProps {
  importer: Pick<ImportJobControl, "quota" | "unavailable">;
  onRetry: () => void;
}

export function RetryButton({ importer: { quota, unavailable }, onRetry }: RetryButtonProps) {
  const costId = useId();
  const showsCost = quota !== undefined && quota.remaining > 0;
  if (unavailable) return null;
  return (
    <div className="flex flex-col gap-2 md:flex-row md:items-center md:gap-3">
      <button
        type="button"
        aria-describedby={showsCost ? costId : undefined}
        className={buttonClass("secondary")}
        onClick={onRetry}
      >
        다시 시도
      </button>
      {showsCost && <p id={costId}>오늘 횟수를 1회 더 씁니다.</p>}
    </div>
  );
}

interface PendingOutcomeProps {
  view: PendingView;
  importer: Pick<ImportJobControl, "agree" | "quota" | "unavailable">;
  texts: ImportTexts;
  onStart: () => void;
  onDecline: () => void;
  /** 정리하는 동안의 안내 */
  waiting: ReactNode;
  /** 시작하지 못했을 때 덧붙일 것 */
  startErrorNote?: ReactNode;
  /** 실패했을 때 덧붙일 것 */
  failureNote?: ReactNode;
}

/** 진행, 동의, 실패의 안내. 등록과 다시 정리가 함께 쓴다. */
export function PendingOutcome({
  view,
  importer,
  texts,
  onStart,
  onDecline,
  waiting,
  startErrorNote,
  failureNote,
}: PendingOutcomeProps) {
  const retryButton = <RetryButton importer={importer} onRetry={onStart} />;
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
          {startErrorNote}
        </ErrorNotice>
      );
    case "other":
      return (
        <Notice tone={view.finished ? "info" : "warning"}>
          <p>{otherText(view, texts)}</p>
          {view.job.program_id !== null && (
            <NewTabLink to={`/programs/${view.job.program_id}/reimport?job=${view.job.id}`}>
              그 정리 보기
            </NewTabLink>
          )}
        </Notice>
      );
    case "starting":
    case "working":
      return (
        <Notice tone="info">
          <ProgressLine text={progressText(view)} />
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
              {waiting}
            </>
          )}
        </Notice>
      );
    case "consent":
      return (
        <Consent
          view={view}
          declineLabel={texts.decline}
          onAgree={importer.agree}
          onDecline={onDecline}
        />
      );
    case "consentRejected":
      return (
        <Notice tone="warning">
          <p>{view.message}</p>
          {retryButton}
        </Notice>
      );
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
          {failureNote}
        </Notice>
      );
  }
}

/** 초안을 만드는 입력과 버튼을 묶는 상자 */
export const draftBoxClass = "rounded-control border border-draft-line bg-draft p-3.5";

/** 시작 버튼과 남은 횟수 (UX 스펙 4.2). 0회여도 0시가 지났을 수 있어 버튼을 막지 않는다. */
export function StartRow({
  importer: { view, quota, unavailable, locked },
  texts,
  onStart,
  blocked,
  children,
}: {
  importer: Pick<ImportJobControl, "quota" | "unavailable" | "locked"> & {
    view: { kind: string };
  };
  texts: ImportTexts;
  onStart: () => void;
  /** 다른 정리가 진행 중이라 지금 시작할 수 없는 까닭 */
  blocked?: string;
  /** 버튼과 한 줄에 놓을 입력란 */
  children?: ReactNode;
}) {
  const quotaId = useId();
  const blockedId = useId();
  // 진행 중이거나 동의를 기다리는 정리는 이미 횟수를 썼고, 거절된 뒤에는 서버의 문구가 같은 말을 한다.
  const isUsedUp =
    quota?.remaining === 0 && !locked && !["limit", "consent"].includes(view.kind);
  const quotaText = quota && !unavailable && (
    <p id={quotaId}>
      오늘 {quota.limit}회 중 {quota.remaining}회 남음
    </p>
  );
  return (
    <div className="flex flex-col gap-2">
      {/* 쓸 수 없게 되어도 입력란을 새로 만들지 않아 초점이 남는다. */}
      <div
        className={`flex flex-col gap-2 md:flex-row md:gap-3 ${children ? "md:items-start" : "md:items-center"}`}
      >
        {children && <div className="min-w-0 flex-1">{children}</div>}
        {!unavailable && (
          <button
            type="button"
            aria-disabled={locked || blocked !== undefined}
            aria-describedby={
              [quota && quotaId, blocked && blockedId].filter(Boolean).join(" ") || undefined
            }
            // 이름 줄(20px)과 간격(4px)만큼 내려 입력란과 나란히 둔다.
            className={`${buttonClass("draft")} shrink-0 aria-disabled:cursor-default aria-disabled:opacity-70 ${children ? "md:mt-6" : ""}`}
            onClick={onStart}
          >
            <Icon name="spark" className="size-4" />
            {locked ? texts.starting : texts.start}
          </button>
        )}
        {!children && quotaText}
      </div>
      {children && quotaText}
      {unavailable && <p>{texts.unavailable}</p>}
      {!unavailable && blocked && <p id={blockedId}>{blocked}</p>}
      {!unavailable && isUsedUp && <p>{texts.usedUp}</p>}
    </div>
  );
}
