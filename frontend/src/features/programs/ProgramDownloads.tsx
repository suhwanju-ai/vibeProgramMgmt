import { useState } from "react";

import { buttonClass } from "../../components/button-class";
import { ExternalLink } from "../../components/ExternalLink";
import { Panel } from "../../components/Panel";
import { formatDate } from "../../datetime";
import { externalUrl } from "../../external-url";
import { formatBytes } from "./file-rules";
import { filePath, type Program, type ProgramFile, storeNames, stores } from "./program";

/** 브라우저가 복사를 막는 환경(HTTPS가 아님)이면 그리지 않는다. */
function CopyHash({ sha256, label }: { sha256: string; label: string }) {
  const [result, setResult] = useState<{ message: string; key: number }>();
  if (!navigator.clipboard) return null;

  async function copy() {
    let message = "복사했습니다.";
    try {
      await navigator.clipboard.writeText(sha256);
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

interface InstallerProps {
  file: ProgramFile;
  ownerName: string;
  /** 여러 개면 버튼의 낭독 이름에 파일 이름을 넣는다. */
  oneOfMany: boolean;
}

function Installer({ file, ownerName, oneOfMany }: InstallerProps) {
  const name = file.original_name ?? "설치 파일";
  const labelFor = (action: string) => (oneOfMany ? `${name} ${action}` : action);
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
      </div>
    </li>
  );
}

/** 로컬 프로그램과 앱을 받는 방법 (UX 스펙 5.2). 하나도 없으면 그리지 않는다. */
export function ProgramDownloads({ program }: { program: Program }) {
  const { installers } = program;
  const links = [
    { name: "다운로드 페이지", url: program.download_url },
    ...stores.map((store) => ({
      name: `${storeNames[store]}로 이동`,
      url: program.store_urls[store],
    })),
  ].filter(({ url }) => externalUrl(url));
  if (installers.length === 0 && links.length === 0) return null;

  return (
    <Panel title="받기">
      {installers.length > 0 && (
        <div className="flex flex-col gap-4">
          <p className="rounded-control border border-warning bg-warning-bg p-4 text-warning">
            회원이 올린 파일이며 악성 코드 검사를 하지 않습니다. 등록자를 확인하고 받아 주세요.
          </p>
          <ul aria-label="설치 파일" className="flex flex-col gap-4">
            {installers.map((file) => (
              <Installer
                key={file.id}
                file={file}
                ownerName={program.owner.name}
                oneOfMany={installers.length > 1}
              />
            ))}
          </ul>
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
