import type { MouseEvent } from "react";
import { Link } from "react-router";

import { textLinkClass } from "../../components/button-class";
import { formatDate } from "../../datetime";
import { StatusDot, SuspendedOwnerBadge, VisibilityBadge } from "./badges";
import { type ProgramItem, typeNames } from "./program";
import { ProgramIcon } from "./ProgramIcon";

const SHOWN_TAGS = 4;

interface ProgramCardProps {
  program: ProgramItem;
  showVisibility: boolean;
  /** 내 프로그램이면 등록자 대신 수정 링크를 둔다. */
  mine: boolean;
  /** 이 태그를 조건에 더한 주소 */
  tagPath: (tag: string) => string;
  onTagClick: (event: MouseEvent, tag: string) => void;
}

/**
 * 이름 링크의 누르는 영역을 카드 전체로 넓히고, 태그와 수정 링크만 그 위에 둔다.
 * `isolate`가 없으면 그 링크들이 휴대폰의 아래쪽 탭 위로 올라온다.
 */
export function ProgramCard({
  program,
  showVisibility,
  mine,
  tagPath,
  onTagClick,
}: ProgramCardProps) {
  const { tags } = program;
  return (
    <li className="relative isolate flex min-w-0 flex-col gap-3 rounded-panel border border-line bg-surface p-4 transition hover:shadow-card motion-safe:hover:-translate-y-0.5 md:p-4.5">
      <ProgramIcon iconId={program.icon_id} name={program.name} />
      <div>
        <p className="text-caption text-muted">{typeNames[program.type]}</p>
        <h2 className="text-heading">
          <Link
            to={`/programs/${program.id}`}
            className="after:absolute after:inset-0 after:rounded-panel hover:text-primary"
          >
            <bdi>{program.name}</bdi>
          </Link>
        </h2>
      </div>
      <p className="text-label font-normal text-muted">
        <bdi>{program.summary}</bdi>
      </p>
      {tags.length > 0 && (
        <ul aria-label="태그" className="flex flex-wrap items-center gap-x-2">
          {tags.slice(0, SHOWN_TAGS).map((tag) => (
            <li key={tag} className="min-w-0">
              <Link
                to={tagPath(tag)}
                className="group relative z-1 inline-flex min-h-11 min-w-11 items-center font-mono text-caption text-muted"
                onClick={(event) => onTagClick(event, tag)}
              >
                <bdi className="min-w-0 rounded-control bg-tile px-2 py-1 group-hover:text-primary group-hover:underline">
                  {tag}
                </bdi>
              </Link>
            </li>
          ))}
          {tags.length > SHOWN_TAGS && (
            <li className="text-caption text-muted">외 {tags.length - SHOWN_TAGS}개</li>
          )}
        </ul>
      )}
      <div className="mt-auto flex flex-col gap-2 border-t border-line pt-3">
        <p className="flex flex-wrap items-center justify-between gap-2">
          <StatusDot status={program.status} />
          {showVisibility && <VisibilityBadge visibility={program.visibility} />}
          {!mine && program.owner.suspended && <SuspendedOwnerBadge />}
        </p>
        <div className="flex flex-wrap items-center justify-between gap-x-4">
          <p className="text-caption text-muted">
            {!mine && (
              <>
                등록자 <bdi>{program.owner.name}</bdi> ·{" "}
              </>
            )}
            {formatDate(program.updated_at)} 수정
          </p>
          {mine && program.can_edit && (
            <Link
              to={`/programs/${program.id}/edit`}
              aria-label={`${program.name} 수정`}
              className={`relative z-1 min-w-11 justify-center ${textLinkClass}`}
            >
              수정
            </Link>
          )}
        </div>
      </div>
    </li>
  );
}
