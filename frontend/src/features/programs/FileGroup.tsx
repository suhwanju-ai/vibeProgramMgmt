import { type ReactNode, type Ref, useEffect, useId, useRef, useState } from "react";

import { buttonClass } from "../../components/button-class";
import type { Storage } from "../auth/session";
import { FILE_COUNT_LIMIT, formatBytes, imageAccept, maxBytes } from "./file-rules";
import type { FileKind } from "./program";

const titles: Record<FileKind, string> = {
  icon: "아이콘",
  screenshot: "스크린샷",
  installer: "설치 파일",
};

function describeRules(kind: FileKind, storage: Storage, count: number): string {
  const size = formatBytes(maxBytes(kind, storage));
  switch (kind) {
    case "icon":
      return `PNG, JPG, WebP. ${size}까지`;
    case "screenshot":
      return `PNG, JPG, WebP. 한 장에 ${size}, ${FILE_COUNT_LIMIT}장까지. 스크린샷 ${count} / ${FILE_COUNT_LIMIT}장`;
    case "installer":
      return `EXE, MSI, MSIX, ZIP, 7Z, TAR.GZ, DMG, PKG, DEB, RPM, AppImage, APK, IPA. 한 개에 ${size}, ${FILE_COUNT_LIMIT}개까지`;
  }
}

interface FileGroupProps {
  kind: FileKind;
  storage: Storage;
  /** 이미 있거나 올라갈 파일의 수 */
  count: number;
  onPick: (files: File[]) => void;
  /** 고를 수 없는 이유. 있으면 버튼 대신 보여 준다. */
  unavailable?: string;
  /** 제목 바로 아래의 안내 */
  note?: ReactNode;
  /** 코드로 초점을 옮길 때 쓴다. */
  headingRef?: Ref<HTMLHeadingElement>;
  children?: ReactNode;
}

/** 아이콘, 스크린샷, 설치 파일의 묶음 하나 (UX 스펙 8.1) */
export function FileGroup({
  kind,
  storage,
  count,
  onPick,
  unavailable,
  note,
  headingRef,
  children,
}: FileGroupProps) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const label = kind !== "icon" ? `${titles[kind]} 추가` : count > 0 ? "아이콘 바꾸기" : "아이콘 고르기";

  return (
    <section aria-labelledby={id} className="@container flex flex-col gap-3">
      <h3 id={id} ref={headingRef} tabIndex={-1} className="text-label">
        {titles[kind]}
      </h3>
      {note}
      {children}
      {unavailable ? (
        <p className="text-muted">{unavailable}</p>
      ) : (
        <div className="flex flex-col gap-1">
          <input
            ref={inputRef}
            type="file"
            hidden
            data-kind={kind}
            multiple={kind !== "icon"}
            accept={kind === "installer" ? undefined : imageAccept}
            onChange={(event) => {
              const files = [...(event.target.files ?? [])];
              // 같은 파일을 다시 골라도 알 수 있게 비운다.
              event.target.value = "";
              if (files.length > 0) onPick(files);
            }}
          />
          <div>
            <button
              type="button"
              aria-describedby={`${id}-help`}
              className={buttonClass("secondary")}
              onClick={() => inputRef.current!.click()}
            >
              {label}
            </button>
          </div>
          <p id={`${id}-help`} className="text-caption text-muted">
            {describeRules(kind, storage, count)}
          </p>
        </div>
      )}
    </section>
  );
}

export const fileListClass = "flex flex-col gap-2";
export const fileRowClass =
  "flex flex-col gap-3 rounded-control border border-line p-3 @min-[26rem]:flex-row @min-[26rem]:items-center";

const thumbnailClass = "size-16 shrink-0 rounded-control bg-paper object-contain";

/** 이름이 옆에 있으므로 대체 글은 비운다. */
export function Thumbnail({ src }: { src: string }) {
  return <img src={src} alt="" loading="lazy" className={thumbnailClass} />;
}

/** 아직 올리지 않은 이미지 */
export function FileThumbnail({ file }: { file: File }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return src ? <Thumbnail src={src} /> : <div className={thumbnailClass} />;
}
