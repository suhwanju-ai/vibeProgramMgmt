import { type ReactNode, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";

import { buttonClass } from "../../components/button-class";
import { fileListClass, fileRowClass } from "./FileGroup";
import { formatBytes } from "./file-rules";
import type { ProgramFilesControl, Upload } from "./program-files";

function Progress({ file, percent }: { file: File; percent?: number }) {
  return (
    <progress
      aria-label={`${file.name} 올리기`}
      max={100}
      value={percent}
      className="upload-progress"
    />
  );
}

function UploadStatus({ file, state }: Upload) {
  switch (state.status) {
    case "waiting":
      return <p className="text-caption text-muted">기다리는 중</p>;
    case "uploading":
      return (
        <>
          <Progress file={file} percent={state.percent} />
          <p className="text-caption text-muted">
            {state.percent}% · {formatBytes((file.size * state.percent) / 100)} /{" "}
            {formatBytes(file.size)}
          </p>
        </>
      );
    case "checking":
      // 100%로 끝난 것처럼 보이지 않게 끝을 정하지 않은 막대로 바꾼다.
      return (
        <>
          <Progress file={file} />
          <p className="text-caption text-muted">파일을 확인하는 중…</p>
        </>
      );
    case "done":
      return <p className="text-caption text-success">올렸습니다.</p>;
    case "stopped":
      return <p className="text-caption text-muted">올리지 않았습니다.</p>;
    case "failed":
      return <p className="text-caption text-danger">오류: {state.reason}</p>;
  }
}

interface UploadRowProps {
  upload: Upload;
  control: ProgramFilesControl;
  onRemoved: () => void;
  quotaNote: ReactNode;
}

function UploadRow({ upload, control, onRemoved, quotaNote }: UploadRowProps) {
  const { key, file, state } = upload;
  const ref = useRef<HTMLLIElement>(null);
  // 상태가 바뀌어 누른 버튼이 사라지면 초점을 이 줄에 남긴다.
  const hadFocus = ref.current?.contains(document.activeElement);
  useLayoutEffect(() => {
    if (hadFocus && !ref.current!.contains(document.activeElement)) ref.current!.focus();
  });

  const action = (label: string, onClick: () => void) => (
    <button
      type="button"
      aria-label={`${file.name} ${label}`}
      className={buttonClass("secondary")}
      onClick={onClick}
    >
      {label}
    </button>
  );
  const canRetry = state.status === "stopped" || (state.status === "failed" && state.retryable);

  return (
    <li ref={ref} tabIndex={-1} className={fileRowClass}>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p>
          <bdi>{file.name}</bdi>
        </p>
        <UploadStatus {...upload} />
        {state.status === "failed" && state.overQuota && quotaNote}
      </div>
      {state.status === "uploading" && action("취소", () => control.cancel(key))}
      {canRetry && action("다시 시도", () => control.retry(key))}
      {["waiting", "failed", "stopped"].includes(state.status) &&
        action("빼기", () => {
          flushSync(() => control.remove(key));
          onRemoved();
        })}
    </li>
  );
}

interface UploadListProps {
  uploads: Upload[];
  control: ProgramFilesControl;
  /** 줄이 사라진 뒤 초점을 옮길 때 */
  onRemoved: () => void;
  /** 저장 공간이 모자라 올리지 못한 이유 아래에 덧붙인다. */
  quotaNote?: ReactNode;
}

/** 올리는 파일의 상태 (UX 스펙 8.4) */
export function UploadList({ uploads, control, onRemoved, quotaNote }: UploadListProps) {
  if (uploads.length === 0) return null;
  return (
    <ul aria-label="올리는 파일" className={fileListClass}>
      {uploads.map((upload) => (
        <UploadRow
          key={upload.key}
          upload={upload}
          control={control}
          onRemoved={onRemoved}
          quotaNote={quotaNote}
        />
      ))}
    </ul>
  );
}

/** 낭독기에는 퍼센트를 읽어 주지 않고 시작, 완료, 실패만 알린다. */
export function UploadAnnouncement({ control }: { control: ProgramFilesControl }) {
  return (
    <p role="status" className="sr-only">
      {control.announcement}
    </p>
  );
}
