import type { ReactNode } from "react";
import { Link } from "react-router";

import { textLinkClass } from "../../components/button-class";
import { ExternalLink } from "../../components/ExternalLink";
import { Panel } from "../../components/Panel";
import { formatDate } from "../../datetime";
import { externalUrl } from "../../external-url";
import { programsPath } from "./conditions";
import { osNames, type Program, UNNAMED_VERSION } from "./program";
import { VersionsLink } from "./ProgramDownloads";

/** 회원이 넣은 글이 여럿이면 쉼표가 든 항목과 헷갈리지 않게 하나씩 나눠 보여 준다. */
function Items({ children }: { children: ReactNode }) {
  return <ul className="flex flex-wrap items-center gap-x-2">{children}</ul>;
}
const itemClass = "min-w-0 rounded-control bg-tile px-2 py-1 font-mono text-caption";

/** 분류 말고는 값이 없으면 줄을 뺀다 (UX 스펙 5.3). */
export function ProgramInfo({
  program,
  onShowVersions,
}: {
  program: Program;
  /** 변경 이력으로 초점을 옮긴다. */
  onShowVersions: () => void;
}) {
  const { version, category, supported_os, tech_stack, tags, github_url } = program;
  const rows: [name: string, value: ReactNode][] = [
    ["등록자", <bdi>{program.owner.name}</bdi>],
    [
      "버전",
      (version || program.version_count > 0) && (
        <span className="flex flex-wrap items-center gap-x-4">
          <bdi>{version ?? UNNAMED_VERSION}</bdi>
          {program.version_count > 0 && (
            <VersionsLink onClick={onShowVersions}>변경 이력</VersionsLink>
          )}
        </span>
      ),
    ],
    ["분류", category ? <bdi>{category.name}</bdi> : "분류 없음"],
    ["지원 OS", supported_os.map((os) => osNames[os]).join(", ")],
    [
      "기술 스택",
      tech_stack.length > 0 && (
        <Items>
          {tech_stack.map((item, index) => (
            <li key={index} className={`my-1 ${itemClass}`}>
              <bdi>{item}</bdi>
            </li>
          ))}
        </Items>
      ),
    ],
    [
      "태그",
      tags.length > 0 && (
        <Items>
          {tags.map((tag) => (
            <li key={tag} className="min-w-0">
              <Link
                to={programsPath({ tags: [tag] })}
                className="group inline-flex min-h-11 min-w-11 items-center text-primary"
              >
                <bdi className={`${itemClass} group-hover:underline`}>{tag}</bdi>
              </Link>
            </li>
          ))}
        </Items>
      ),
    ],
    [
      "GitHub",
      externalUrl(github_url) && (
        <ExternalLink url={github_url} className={textLinkClass}>
          GitHub 저장소
        </ExternalLink>
      ),
    ],
    ["등록일", formatDate(program.created_at)],
    ["최근 수정일", formatDate(program.updated_at)],
  ];

  return (
    <Panel title="프로그램 정보">
      <dl className="flex flex-col divide-y divide-line">
        {rows.map(
          ([name, value]) =>
            value && (
              <div key={name} className="py-2.5 first:pt-0 last:pb-0">
                <dt className="text-caption text-muted">{name}</dt>
                <dd>{value}</dd>
              </div>
            ),
        )}
      </dl>
    </Panel>
  );
}
