import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, type Ref, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { isNotFound, isOutcomeUnknown } from "../../api/errors";
import { buttonClass } from "../../components/button-class";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Panel } from "../../components/Panel";
import { formatDate } from "../../datetime";
import { assertSameMember, type Storage } from "../auth/session";
import { FileGroup, fileListClass, fileRowClass, Thumbnail } from "./FileGroup";
import { filesOf, formatBytes } from "./file-rules";
import {
  deleteFile,
  type FileKind,
  fileKinds,
  filePath,
  type ProgramFile,
  type ProgramType,
} from "./program";
import type { ProgramFilesControl } from "./program-files";
import { StorageUsage } from "./StorageUsage";
import { UploadAnnouncement, UploadList } from "./UploadList";

/** 이미지 이름은 서버가 주지 않는다. */
function fileName({ kind, original_name }: ProgramFile, index: number): string {
  if (kind === "icon") return "아이콘";
  return kind === "screenshot" ? `스크린샷 ${index + 1}` : (original_name ?? "설치 파일");
}

function deleteQuestion(file: ProgramFile, index: number): string {
  if (file.kind === "icon") return "아이콘을 삭제할까요?";
  return file.kind === "screenshot"
    ? `${index + 1}번째 스크린샷을 삭제할까요?`
    : `${fileName(file, index)} 파일을 삭제할까요?`;
}

interface FileManagerProps {
  memberId: string;
  storage: Storage;
  isOwner: boolean;
  /** 양식에서 고른 종류가 아니라 저장된 종류 */
  savedType: ProgramType;
  selectedType: ProgramType | "";
  control: ProgramFilesControl;
  /** 저장된 지금 버전의 이름 */
  version: string | null;
  /** 이전 버전의 파일을 지우러 가는 링크 */
  previousFilesLink: ReactNode;
  /** 마지막 설치 파일을 지웠을 때 */
  onInstallersCleared: () => void;
  headingRef: Ref<HTMLHeadingElement>;
}

/** 수정 화면의 파일. 저장 버튼과 관계없이 바로 올리고 지운다 (UX 스펙 8.3). */
export function FileManager({
  memberId,
  storage,
  isOwner,
  savedType,
  selectedType,
  control,
  version,
  previousFilesLink,
  onInstallersCleared,
  headingRef,
}: FileManagerProps) {
  const queryClient = useQueryClient();
  const headings = useRef<Partial<Record<FileKind, HTMLHeadingElement | null>>>({});
  const buttonRef = useRef<HTMLButtonElement>(null);
  /** 지울지 묻는 중인 파일. 그사이 목록이 바뀌어도 물은 글은 그대로 둔다. */
  const [asked, setAsked] = useState<{ file: ProgramFile; question: string }>();
  const [deleted, setDeleted] = useState("");

  const deletion = useMutation({
    mutationFn: async ({ id, kind }: ProgramFile): Promise<"deleted" | "gone"> => {
      await assertSameMember(queryClient, memberId);
      try {
        await deleteFile(id);
        return "deleted";
      } catch (error) {
        if (isNotFound(error)) return "gone";
        // 응답만 잃고 삭제는 됐을 수 있다.
        if (isOutcomeUnknown(error)) {
          const latest = await control.refresh();
          if (latest && !filesOf(latest, kind).some((file) => file.id === id)) return "gone";
        }
        throw error;
      }
    },
  });

  function closeDialog() {
    // 대화 상자가 닫혀야 뒤쪽 버튼이 초점을 받을 수 있다.
    flushSync(() => setAsked(undefined));
  }

  function confirmDelete(file: ProgramFile) {
    deletion.mutate(file, {
      onSuccess: (outcome) => {
        closeDialog();
        control.drop(file.id);
        setDeleted(
          outcome === "deleted" ? "파일을 삭제했습니다." : "이미 삭제된 파일입니다.",
        );
        headings.current[file.kind]?.focus();
        const { installers } = control.latestFiles();
        if (file.kind === "installer" && installers.length === 0) onInstallersCleared();
      },
    });
  }

  function renderGroup(kind: FileKind) {
    const files = filesOf(control.files, kind);
    const uploads = control.uploads.filter((upload) => upload.kind === kind);
    return (
      <FileGroup
        key={kind}
        kind={kind}
        storage={storage}
        count={files.length}
        unavailable={
          kind === "installer" && savedType === "website"
            ? "종류를 저장한 뒤 설치 파일을 올릴 수 있습니다."
            : undefined
        }
        note={
          kind === "installer" &&
          savedType !== "website" && (
            <div className="text-caption text-muted">
              <p>
                지금 버전{version !== null && <bdi>({version})</bdi>}의 파일입니다.
              </p>
              {files.length > 0 && (
                <p>
                  새 버전을 내는 것이라면 파일을 지우지 말고 새 버전을 만들어 주세요. 이전 파일이
                  보관됩니다.
                </p>
              )}
            </div>
          )
        }
        onPick={(picked) => {
          setDeleted("");
          control.add(kind, picked);
        }}
        headingRef={(element) => {
          headings.current[kind] = element;
        }}
      >
        {files.length > 1 && (
          <p className="text-caption text-muted">올린 순서대로 표시됩니다.</p>
        )}
        {files.length > 0 && (
          <ul className={fileListClass}>
            {files.map((file, index) => {
              const name = fileName(file, index);
              return (
                <li key={file.id} className={fileRowClass}>
                  {kind !== "installer" && <Thumbnail src={filePath(file.id)} />}
                  <div className="min-w-0 flex-1">
                    <p>
                      <bdi>{name}</bdi>
                    </p>
                    {kind === "installer" && (
                      <p className="text-caption text-muted">
                        {formatBytes(file.size)} · {formatDate(file.created_at)}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    aria-label={`${name} 삭제`}
                    className={buttonClass("danger")}
                    onClick={(event) => {
                      buttonRef.current = event.currentTarget;
                      deletion.reset();
                      setDeleted("");
                      setAsked({ file, question: deleteQuestion(file, index) });
                    }}
                  >
                    삭제
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <UploadList
          uploads={uploads}
          control={control}
          onRemoved={() => headings.current[kind]?.focus()}
          quotaNote={
            control.previousInstallers > 0 && (
              <div className="text-caption">
                <p>
                  이전 버전의 설치 파일 {control.previousInstallers}개도 용량에 들어갑니다.
                </p>
                {previousFilesLink}
              </div>
            )
          }
        />
      </FileGroup>
    );
  }

  const showInstallers = savedType !== "website" || !["", "website"].includes(selectedType);

  return (
    <Panel
      title="파일"
      description="파일은 저장 버튼과 관계없이 바로 올라가고 바로 지워집니다."
      headingRef={headingRef}
    >
      {isOwner && <StorageUsage storage={storage} />}
      {fileKinds.filter((kind) => kind !== "installer" || showInstallers).map(renderGroup)}
      <p role="status" className="text-success empty:hidden">
        {deleted}
      </p>
      <UploadAnnouncement control={control} />
      {asked && (
        <ConfirmDialog
          title={asked.question}
          description="바로 지워지며 되돌릴 수 없습니다."
          confirmLabel="파일 삭제"
          pendingLabel="삭제 중…"
          pending={deletion.isPending}
          failure={
            deletion.isError ? { key: deletion.submittedAt, error: deletion.error } : undefined
          }
          onConfirm={() => confirmDelete(asked.file)}
          onCancel={() => {
            closeDialog();
            // 그사이 지워진 파일이면 버튼도 사라졌다.
            const opener = buttonRef.current;
            (opener?.isConnected ? opener : headings.current[asked.file.kind])?.focus();
          }}
        />
      )}
    </Panel>
  );
}
