import { type ReactNode, useState } from "react";

import { buttonClass, textLinkClass } from "../../components/button-class";
import { ExternalLink } from "../../components/ExternalLink";
import { Panel } from "../../components/Panel";
import { canCopyText, copyText } from "../../copy-text";
import { formatDate } from "../../datetime";
import { externalUrl } from "../../external-url";
import { formatBytes } from "./file-rules";
import { filePath, type Program, type ProgramFile, storeNames, stores } from "./program";

/** 브라우저가 복사를 막는 환경이면 그리지 않는다. */
function CopyHash({ sha256, label }: { sha256: string; label: string }) {
  const [result, setResult] = useState<{ message: string; key: number }>();
  if (!canCopyText()) return null;

  async function copy() {
    let message = "복사했습니다.";
    try {
      await copyText(sha256);
    } catch {
      message = "복사하지 못했습니다. 값을 직접 골라 복사해 주세요.";
    }
    // 다시 눌러도 읽히게 새 글로 바꾼다.
    setResult((last) => ({ message, key: (last?.key ?? 0) + 1 }));
  }

  return (
    <>
      <button
        type="button"
        aria-label={label}
        className={buttonClass("secondary")}
        onClick={() => void copy()}
      >
        SHA-256 복사
      </button>
      <p role="status" className="text-caption text-muted">
        {result && <span key={result.key}>{result.message}</span>}
      </p>
    </>
  );
}

export const installerName = (file: ProgramFile) => file.original_name ?? "설치 파일";

/** 설치 파일 앞에 두는 경고 */
export const InstallerWarning = () => (
  <p className="rounded-control border border-warning bg-warning-bg p-4 text-warning">
    회원이 올린 파일이며 악성 코드 검사를 하지 않습니다. 등록자를 확인하고 받아 주세요.
  </p>
);

interface InstallerProps {
  file: ProgramFile;
  ownerName: string;
  /** 버튼의 낭독 이름 앞에 넣어 어느 파일인지 알린다. 하나뿐이면 비운다. */
  labelPrefix?: string;
  /** 다른 버튼 뒤에 둔다. */
  action?: ReactNode;
}

export function Installer({ file, ownerName, labelPrefix, action }: InstallerProps) {
  const name = installerName(file);
  const labelFor = (label: string) => (labelPrefix ? `${labelPrefix} ${label}` : label);
  return (
    <li className="flex flex-col gap-3 rounded-control border border-line p-4">
      <div>
        <p className="text-label">
          <bdi>{name}</bdi>
        </p>
        <p className="text-caption text-muted">
          {formatBytes(file.size)} · 등록자 <bdi>{ownerName}</bdi> · {formatDate(file.created_at)}
        </p>
      </div>
      <p className="text-caption">
        SHA-256 <code className="font-mono break-all select-all">{file.sha256}</code>
      </p>
      <div className="flex flex-col gap-3 md:flex-row md:flex-wrap md:items-center">
        <a
          href={filePath(file.id)}
          download
          aria-label={labelFor("다운로드")}
          className={buttonClass("primary")}
        >
          다운로드
        </a>
        <CopyHash sha256={file.sha256} label={labelFor("SHA-256 복사")} />
        {action}
      </div>
    </li>
  );
}

/** 같은 화면의 변경 이력으로 가는 링크. 주소는 바꾸지 않는다. */
export function VersionsLink({ onClick, children }: { onClick: () => void; children: string }) {
  return (
    <a
      href="#versions"
      className={textLinkClass}
      onClick={(event) => {
        event.preventDefault();
        onClick();
      }}
    >
      {children}
    </a>
  );
}

/** 로컬 프로그램과 앱을 받는 방법 (UX 스펙 5.2). 하나도 없으면 그리지 않는다. */
export function ProgramDownloads({
  program,
  onShowVersions,
}: {
  program: Program;
  /** 변경 이력으로 초점을 옮긴다. */
  onShowVersions: () => void;
}) {
  const { installers, previous_installer_count: previousCount } = program;
  const onlyPrevious = installers.length === 0 && previousCount > 0;
  const links = [
    { name: "다운로드 페이지", url: program.download_url },
    ...stores.map((store) => ({
      name: `${storeNames[store]}로 이동`,
      url: program.store_urls[store],
    })),
  ].filter(({ url }) => externalUrl(url));
  if (installers.length === 0 && links.length === 0 && !onlyPrevious) return null;

  return (
    <Panel title="받기">
      {installers.length > 0 && (
        <div className="flex flex-col gap-4">
          <InstallerWarning />
          <ul aria-label="설치 파일" className="flex flex-col gap-4">
            {installers.map((file) => (
              <Installer
                key={file.id}
                file={file}
                ownerName={program.owner.name}
                labelPrefix={installers.length > 1 ? installerName(file) : undefined}
              />
            ))}
          </ul>
        </div>
      )}
      {onlyPrevious && (
        <div>
          <p>
            지금 버전에는 올린 설치 파일이 없습니다. 이전 버전의 설치 파일이 {previousCount}개
            있습니다.
          </p>
          <VersionsLink onClick={onShowVersions}>변경 이력에서 보기</VersionsLink>
        </div>
      )}
      {links.map(({ name, url }) => (
        <ExternalLink key={name} url={url} className={buttonClass("secondary")} showHost>
          {name}
        </ExternalLink>
      ))}
    </Panel>
  );
}
