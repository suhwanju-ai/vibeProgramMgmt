import { type ReactNode, useId, useRef } from "react";

import { describeError, isOutcomeUnknown } from "../../api/errors";
import { buttonClass } from "../../components/button-class";
import { Icon } from "../../components/Icon";
import { Panel } from "../../components/Panel";
import {
  draftBoxClass,
  ErrorNotice,
  IntegrationsLink,
  Notice,
  ProgressLine,
  RetryButton,
} from "./ImportOutcome";
import type { FillReport } from "./fill";
import { Report, StatusLine } from "./ImportPanel";
import { README_RULES, readmeAccept } from "./readme-draft";
import type { ProgramImport } from "./use-import";
import type { ImportJobControl } from "./use-import-job";
import type { ReadmeDraftControl, ReadmeView } from "./use-readme-draft";

const WAITING = "README.md를 정리하는 중";
const UNKNOWN = "정리가 이미 시작되어 오늘 횟수에 들었을 수 있습니다.";

/** 화면마다 다른 말 */
export interface ReadmeTexts {
  title: string;
  description: string;
  /** 기다리는 동안의 안내 */
  waiting: string;
  stopped: string;
  /** 요청이 실패했을 때 덧붙일 것 */
  errorNote?: string;
  unavailable: string;
  /** 다 만들었을 때 보여 줄 말 */
  done: string;
  /** 다 만들었을 때 읽어 줄 말. 초점이 옮겨져 다른 것이 읽히면 비운다. */
  doneAnnouncement: string;
}

const formTexts: ReadmeTexts = {
  title: "README.md로 초안 만들기",
  description:
    "README.md 파일을 관리자가 설정한 ModelDock 서버로 보내 빈 항목을 채웁니다. 포털은 파일을 저장하지 않습니다.",
  waiting:
    "몇 분 걸릴 수 있습니다. 기다리는 동안 다른 항목을 입력할 수 있습니다. 먼저 등록하거나 이 화면을 떠나면 정리 결과는 쓰지 않습니다.",
  stopped:
    "결과를 양식에 채우지 않습니다. 서버에서 앞선 정리가 끝난 뒤에 다시 시작할 수 있습니다.",
  errorNote: "아래에 직접 입력해 등록할 수도 있습니다.",
  unavailable: "지금은 README.md로 초안을 만들 수 없습니다. 직접 입력해 등록해 주세요.",
  done: "README.md로 빈 항목을 채웠습니다. 내용을 확인한 뒤 등록해 주세요.",
  doneAnnouncement: "README.md로 빈 항목을 채웠습니다. 내용을 확인한 뒤 등록해 주세요.",
};

/** 단계가 바뀔 때 한 번 읽어 줄 말 */
function announce(view: ReadmeView<unknown>, texts: ReadmeTexts): string {
  switch (view.kind) {
    case "idle":
      return "";
    case "waiting":
      return WAITING;
    case "stopped":
      return texts.stopped;
    case "invalid":
    case "limit":
      return view.message;
    case "error":
      return describeError(view.error).message;
    case "filled":
      return view.result.status === "partial" ? (view.result.message ?? "") : texts.doneAnnouncement;
  }
}

interface ReadmeControl<T> extends Pick<ImportJobControl, "quota" | "unavailable" | "locked"> {
  readme: ReadmeDraftControl<T>;
}

interface ReadmeSectionProps<T> {
  importer: ReadmeControl<T>;
  texts: ReadmeTexts;
  /** 결과 아래에 덧붙일 것 */
  renderReport?: (report: T) => ReactNode;
}

function Outcome<T>({
  importer,
  texts,
  renderReport,
  onStop,
}: ReadmeSectionProps<T> & { onStop: () => void }) {
  const { view, start } = importer.readme;
  switch (view.kind) {
    case "idle":
      return null;
    case "waiting":
      return (
        <Notice tone="info">
          <ProgressLine text={WAITING} />
          <p className="break-all">
            <bdi>{view.fileName}</bdi>
          </p>
          <p>{texts.waiting}</p>
          <div>
            <button type="button" className={buttonClass("secondary")} onClick={onStop}>
              README 결과를 기다리지 않기
            </button>
          </div>
        </Notice>
      );
    case "stopped":
      return (
        <Notice tone="info">
          <p>{texts.stopped}</p>
        </Notice>
      );
    case "invalid":
      return (
        <Notice tone="danger">
          <p>{view.message}</p>
        </Notice>
      );
    case "limit":
      return (
        <Notice tone="warning">
          <p>{view.message}</p>
        </Notice>
      );
    case "error":
      return (
        <ErrorNotice error={view.error}>
          {isOutcomeUnknown(view.error) && <p>{UNKNOWN}</p>}
          {texts.errorNote && <p>{texts.errorNote}</p>}
        </ErrorNotice>
      );
    case "filled": {
      const isPartial = view.result.status === "partial";
      return (
        <Notice tone={isPartial ? "warning" : "success"}>
          <p>{isPartial ? view.result.message : texts.done}</p>
          {isPartial && <IntegrationsLink job={view.result} />}
          {renderReport?.(view.report)}
          {isPartial && <RetryButton importer={importer} onRetry={() => start(view.file)} />}
        </Notice>
      );
    }
  }
}

/** README.md 파일로 초안 만들기 (F25). 파일은 글로 읽어 보내기만 한다. 등록과 다시 정리가 함께 쓴다. */
export function ReadmeSection<T>({
  children,
  ...props
}: ReadmeSectionProps<T> & {
  /** 고르는 버튼 위에 둘 것 */
  children?: ReactNode;
}) {
  const { importer, texts } = props;
  const { readme, quota, unavailable, locked } = importer;
  const inputRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  const isDisabled = readme.waiting || locked;

  function stop() {
    readme.stop();
    buttonRef.current?.focus();
  }

  return (
    <div {...readme.panelProps}>
      <Panel
        title={texts.title}
        description={texts.description}
        headingRef={readme.headingRef}
      >
        {children}
        {unavailable ? (
          <p>{texts.unavailable}</p>
        ) : (
          <div className={`flex flex-col gap-2 ${draftBoxClass}`}>
            <input
              ref={inputRef}
              type="file"
              hidden
              data-kind="readme"
              accept={readmeAccept}
              onChange={(event) => {
                const file = event.target.files?.[0];
                // 같은 파일을 다시 골라도 알 수 있게 비운다.
                event.target.value = "";
                if (file) readme.start(file);
              }}
            />
            <div>
              <button
                ref={buttonRef}
                type="button"
                aria-disabled={isDisabled}
                aria-describedby={`${id}-help`}
                className={`${buttonClass("draft")} aria-disabled:cursor-default aria-disabled:opacity-70`}
                onClick={() => {
                  if (!isDisabled) inputRef.current!.click();
                }}
              >
                <Icon name="spark" className="size-4" />
                {readme.waiting ? "README.md 정리 중…" : "README.md 고르기"}
              </button>
            </div>
            <div id={`${id}-help`} className="text-caption text-muted">
              <p>{README_RULES}</p>
              {quota && <p>자동 정리 횟수를 1회 씁니다.</p>}
              {locked && <p>GitHub 자동 정리가 끝난 뒤에 고를 수 있습니다.</p>}
            </div>
          </div>
        )}
        {/* 보이는 글과 따로 두어 단계가 바뀔 때만 한 번 읽히게 한다. */}
        <p role="status" className="sr-only">
          {announce(readme.view, texts)}
        </p>
        <Outcome {...props} onStop={stop} />
      </Panel>
    </div>
  );
}

/** 등록 화면의 README.md 영역 */
export function ReadmePanel({ importer }: { importer: ProgramImport }) {
  return (
    <ReadmeSection
      importer={importer}
      texts={formTexts}
      renderReport={(report: FillReport) => <Report report={report} source="README" />}
    />
  );
}

function shortStatus(view: ReadmeView<unknown>): string | undefined {
  switch (view.kind) {
    case "idle":
    case "stopped":
      return undefined;
    case "waiting":
      return "정리하는 중";
    case "filled":
      return "빈 항목을 채웠습니다";
    default:
      return "확인이 필요합니다";
  }
}

export function ReadmeStatusLine({ importer: { readme } }: { importer: ProgramImport }) {
  return (
    <StatusLine
      label="README 정리"
      text={shortStatus(readme.view)}
      headingRef={readme.headingRef}
    />
  );
}
