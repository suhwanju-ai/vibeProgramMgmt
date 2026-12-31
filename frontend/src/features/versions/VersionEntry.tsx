import type { ReactNode, Ref } from "react";

import { buttonClass } from "../../components/button-class";
import { SafeMarkdown } from "../../components/SafeMarkdown";
import { formatDate } from "../../datetime";
import type { Program, ProgramFile } from "../programs/program";
import { Installer, installerName, InstallerWarning } from "../programs/ProgramDownloads";
import { type ProgramVersion, versionName } from "./versions";

const describeDate = ({ released_at }: ProgramVersion) =>
  released_at === null ? "날짜 기록 없음" : formatDate(released_at);

interface VersionFilesProps {
  program: Program;
  version: ProgramVersion;
  onDelete: ((file: ProgramFile, button: HTMLButtonElement) => void) | undefined;
}

function VersionFiles({ program, version, onDelete }: VersionFilesProps) {
  const { files } = version;
  if (version.is_current && program.installers.length > 0) {
    return (
      <p className="text-muted">
        설치 파일 {program.installers.length}개는 위의 &apos;받기&apos;에 있습니다.
      </p>
    );
  }
  if (version.files_removed) {
    return <p className="text-muted">오래된 버전이라 설치 파일을 지웠습니다.</p>;
  }
  if (version.is_current || files.length === 0) {
    return program.type === "website" ? null : (
      <p className="text-muted">설치 파일이 없습니다.</p>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <InstallerWarning />
      <ul aria-label={`${versionName(version)} 설치 파일`} className="flex flex-col gap-4">
        {files.map((file) => {
          const label = `${versionName(version)} ${installerName(file)}`;
          return (
            <Installer
              key={file.id}
              file={file}
              ownerName={program.owner.name}
              labelPrefix={label}
              action={
                onDelete && (
                  <button
                    type="button"
                    aria-label={`${label} 삭제`}
                    className={buttonClass("danger")}
                    onClick={(event) => onDelete(file, event.currentTarget)}
                  >
                    삭제
                  </button>
                )
              }
            />
          );
        })}
      </ul>
    </div>
  );
}

interface VersionEntryProps extends VersionFilesProps {
  expanded: boolean;
  onToggle: () => void;
  toggleRef: Ref<HTMLButtonElement>;
  /** 고칠 수 있을 때만 준다. */
  onEdit: (() => void) | undefined;
  editRef: Ref<HTMLButtonElement>;
  /** 고치는 중이면 내용 대신 둔다. */
  form: ReactNode;
}

/** 버전 하나 (6단계 UX 스펙 3.1). 지금 버전은 접지 않는다. */
export function VersionEntry({
  program,
  version,
  expanded,
  onToggle,
  toggleRef,
  onEdit,
  editRef,
  onDelete,
  form,
}: VersionEntryProps) {
  const name = <bdi>{versionName(version)}</bdi>;
  const canCollapse = !version.is_current && !form;
  const shown = version.is_current || expanded;
  return (
    <li className="flex flex-col gap-4 py-4 first:pt-0 last:pb-0">
      {canCollapse ? (
        <h3>
          <button
            ref={toggleRef}
            type="button"
            aria-expanded={expanded}
            className="flex min-h-11 w-full cursor-pointer items-start gap-3 rounded-control py-2 text-left transition-colors hover:bg-paper"
            onClick={onToggle}
          >
            <span aria-hidden="true" className="text-muted">
              {expanded ? "▾" : "▸"}
            </span>
            <span className="min-w-0">
              <span className="block text-label">{name}</span>{" "}
              <span className="block text-caption font-normal text-muted">
                {describeDate(version)}
                {version.files.length > 0 && ` · 설치 파일 ${version.files.length}개`}
              </span>
            </span>
          </button>
        </h3>
      ) : (
        <div>
          <h3 className="flex flex-wrap items-center gap-x-3 gap-y-1 text-label">
            <span className="min-w-0">{name}</span>{" "}
            {version.is_current && (
              <span className="rounded-control bg-success-bg px-3 py-1 text-caption font-normal text-success">
                지금 버전
              </span>
            )}
          </h3>
          <p className="text-caption text-muted">{describeDate(version)}</p>
        </div>
      )}
      {form ||
        (shown && (
          <>
            <SafeMarkdown
              topHeading={4}
              whenEmpty={<p className="text-muted">변경 내용을 적지 않았습니다.</p>}
            >
              {version.notes}
            </SafeMarkdown>
            <VersionFiles program={program} version={version} onDelete={onDelete} />
            {onEdit && (
              <div>
                <button
                  ref={editRef}
                  type="button"
                  aria-label={`${versionName(version)} 고치기`}
                  className={buttonClass("secondary")}
                  onClick={onEdit}
                >
                  고치기
                </button>
              </div>
            )}
          </>
        ))}
    </li>
  );
}
