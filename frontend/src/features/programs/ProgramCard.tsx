import type { MouseEvent } from "react";
import { Link } from "react-router";

import { Icon } from "../../components/Icon";
import { textLinkClass } from "../../components/button-class";
import { formatDate } from "../../datetime";
import { Badge, StatusDot, SuspendedOwnerBadge, VisibilityBadge } from "./badges";
import { type FavoriteResult, useFavorite } from "./favorites";
import { type ProgramItem, type ProgramStats, typeNames } from "./program";
import { ProgramIcon } from "./ProgramIcon";

const SHOWN_TAGS = 4;

/** 768px부터 2칸, 1080px부터 3칸 */
export const cardGridClass = "grid gap-3.5 md:grid-cols-2 lg:grid-cols-3";

/** 처음 불러오는 동안의 카드 자리 */
export function CardPlaceholders() {
  return (
    <div aria-hidden="true" className={cardGridClass}>
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} className="h-72 rounded-panel border border-line bg-surface" />
      ))}
    </div>
  );
}

/** 목록에는 설치 파일이 있는지가 없어 다운로드는 1 이상일 때만 쓴다. */
function describeStats({ view_count, download_count, favorite_count }: ProgramStats): string {
  return [
    ["조회", view_count] as const,
    ...(download_count > 0 ? [["다운로드", download_count] as const] : []),
    ["즐겨찾기", favorite_count] as const,
  ]
    .map(([name, count]) => `${name} ${count.toLocaleString("ko-KR")}`)
    .join(" · ");
}

interface ProgramCardProps {
  program: ProgramItem;
  showVisibility: boolean;
  /** 내 프로그램이면 등록자 대신 수정 링크를 둔다. */
  mine: boolean;
  /** 이 태그를 조건에 더한 주소 */
  tagPath: (tag: string) => string;
  /** 없으면 `tagPath`로 그냥 옮긴다. */
  onTagClick?: (event: MouseEvent, tag: string) => void;
  /** 있을 때만 즐겨찾기 버튼을 둔다. */
  onFavorite?: (result: FavoriteResult) => void;
}

/**
 * 이름 링크의 누르는 영역을 카드 전체로 넓히고, 별과 태그, 수정 링크만 그 위에 둔다.
 * `isolate`가 없으면 그것들이 휴대폰의 아래쪽 탭 위로 올라온다.
 */
export function ProgramCard({
  program,
  showVisibility,
  mine,
  tagPath,
  onTagClick,
  onFavorite,
}: ProgramCardProps) {
  const { tags, alerts } = program;
  const favorite = useFavorite(program, onFavorite);
  return (
    <li
      data-id={program.id}
      className="relative isolate flex min-w-0 flex-col gap-3 rounded-panel border border-line bg-surface p-4 transition hover:shadow-card motion-safe:hover:-translate-y-0.5 md:p-4.5"
    >
      <div className="flex items-start justify-between gap-3">
        <ProgramIcon iconId={program.icon_id} name={program.name} />
        {onFavorite && (
          <button
            {...favorite.buttonProps}
            aria-label={`${program.name} 즐겨찾기`}
            className={`relative z-1 grid size-11 shrink-0 cursor-pointer place-items-center rounded-control transition-colors hover:bg-paper hover:text-primary aria-disabled:cursor-default ${
              favorite.pressed ? "text-primary" : "text-muted"
            }`}
          >
            <Icon name="star" filled={favorite.pressed} />
          </button>
        )}
        {mine && (alerts?.site_down || alerts?.repository_changed) && (
          <div className="flex min-w-0 flex-wrap justify-end gap-2">
            {alerts.site_down && <Badge tone="danger">접속 장애</Badge>}
            {alerts.repository_changed && <Badge tone="info">저장소 변경됨</Badge>}
          </div>
        )}
      </div>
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
                onClick={(event) => onTagClick?.(event, tag)}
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
        {mine && program.stats && (
          <p className="text-caption text-muted">{describeStats(program.stats)}</p>
        )}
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
      {favorite.problem && (
        <p role="alert" className="text-caption text-danger">
          {favorite.problem}
        </p>
      )}
    </li>
  );
}
