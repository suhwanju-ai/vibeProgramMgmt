import { useRef } from "react";
import { flushSync } from "react-dom";

import { buttonClass } from "../../components/button-class";
import { Panel } from "../../components/Panel";
import type { Storage } from "../auth/session";
import { FileGroup, fileListClass, fileRowClass, FileThumbnail } from "./FileGroup";
import { formatBytes, type PickedFile, type Problem } from "./file-rules";
import { type FileKind, fileKinds } from "./program";

export type CheckedPick = PickedFile & { problem: Problem | undefined };

interface FilePickerProps {
  storage: Storage;
  picks: CheckedPick[];
  /** 고른 종류의 프로그램에 설치 파일을 올릴 수 있는지 */
  allowsInstallers: boolean;
  onPick: (kind: FileKind, files: File[]) => void;
  onRemove: (key: number) => void;
}

/** 등록 화면의 파일. 고르기만 하고 등록한 뒤에 올린다 (UX 스펙 8.2). */
export function FilePicker({
  storage,
  picks,
  allowsInstallers,
  onPick,
  onRemove,
}: FilePickerProps) {
  const headings = useRef<Partial<Record<FileKind, HTMLHeadingElement | null>>>({});
  const kinds = fileKinds.filter((kind) => kind !== "installer" || allowsInstallers);
  const rejected = picks.filter(({ kind, problem }) => problem && kinds.includes(kind));

  return (
    <Panel title="파일">
      <p className="text-muted">파일은 프로그램을 등록한 다음 차례로 올립니다.</p>
      {kinds.map((kind) => {
        const mine = picks.filter((pick) => pick.kind === kind);
        return (
          <FileGroup
            key={kind}
            kind={kind}
            storage={storage}
            count={mine.filter(({ problem }) => !problem).length}
            onPick={(files) => onPick(kind, files)}
            headingRef={(element) => {
              headings.current[kind] = element;
            }}
          >
            {mine.length > 0 && (
              <ul className={fileListClass}>
                {mine.map(({ key, file, problem }) => (
                  <li key={key} className={fileRowClass}>
                    {kind !== "installer" && !problem && <FileThumbnail file={file} />}
                    <div className="min-w-0 flex-1">
                      <p>
                        <bdi>{file.name}</bdi>
                      </p>
                      <p className="text-caption text-muted">{formatBytes(file.size)}</p>
                      {problem && (
                        <p className="text-caption text-danger">오류: {problem.reason}</p>
                      )}
                    </div>
                    <button
                      type="button"
                      aria-label={`${file.name} 빼기`}
                      className={buttonClass("secondary")}
                      onClick={() => {
                        flushSync(() => onRemove(key));
                        headings.current[kind]?.focus();
                      }}
                    >
                      빼기
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </FileGroup>
        );
      })}
      <p role="status" className="sr-only">
        {rejected
          .map(({ file, problem }) => `${file.name} 파일은 올리지 않습니다. ${problem!.reason}`)
          .join(" ")}
      </p>
    </Panel>
  );
}
