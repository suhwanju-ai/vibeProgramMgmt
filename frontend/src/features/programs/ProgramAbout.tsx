import { useState } from "react";
import { Link } from "react-router";

import { buttonClass } from "../../components/button-class";
import { Icon } from "../../components/Icon";
import { Panel } from "../../components/Panel";
import { useSafeMarkdown } from "../../components/SafeMarkdown";
import { filePath, type Program } from "./program";

function Screenshot({ id, name, number }: { id: string; name: string; number: number }) {
  const [broken, setBroken] = useState(false);
  const frameClass =
    "flex aspect-16/10 items-center justify-center overflow-hidden rounded-control border border-line bg-paper";
  if (broken) {
    return <p className={`${frameClass} p-4 text-muted`}>이미지를 불러오지 못했습니다.</p>;
  }
  return (
    <a
      href={filePath(id)}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`스크린샷 ${number} 크게 보기(새 탭)`}
      className={frameClass}
    >
      <img
        src={filePath(id)}
        alt={`${name} 스크린샷 ${number}`}
        loading="lazy"
        className="size-full object-contain"
        onError={() => setBroken(true)}
      />
    </a>
  );
}

interface ProgramAboutProps {
  program: Program;
  /** 고칠 수 있을 때만 준다. */
  editPath: string | undefined;
}

/** 소개부터 사용법까지 (UX 스펙 5.3). 값이 없거나 HTML과 이미지뿐이라 보여 줄 것이 없는 패널은 그리지 않는다. */
export function ProgramAbout({ program, editPath }: ProgramAboutProps) {
  const { features, screenshots } = program;
  const description = useSafeMarkdown(program.description);
  const installGuide = useSafeMarkdown(program.install_guide);
  const usageGuide = useSafeMarkdown(program.usage_guide);

  if (!description && !installGuide && !usageGuide && !features.length && !screenshots.length) {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-muted">등록된 소개가 없습니다.</p>
        {editPath && (
          <div>
            <Link to={editPath} className={buttonClass("secondary")}>
              소개 추가하기
            </Link>
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      {description && <Panel title="소개">{description}</Panel>}
      {features.length > 0 && (
        <Panel title="주요 기능">
          <ul className="flex flex-col divide-y divide-line">
            {features.map((feature, index) => (
              <li key={index} className="flex gap-2.5 py-2">
                <Icon name="outward" className="mt-1 size-4 text-primary" />
                <bdi className="min-w-0">{feature}</bdi>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {screenshots.length > 0 && (
        <Panel title="스크린샷" description={`스크린샷 ${screenshots.length}장`}>
          <ul className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {screenshots.map(({ id }, index) => (
              <li key={id}>
                <Screenshot id={id} name={program.name} number={index + 1} />
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {installGuide && <Panel title="설치와 실행 방법">{installGuide}</Panel>}
      {usageGuide && <Panel title="사용법">{usageGuide}</Panel>}
    </>
  );
}
