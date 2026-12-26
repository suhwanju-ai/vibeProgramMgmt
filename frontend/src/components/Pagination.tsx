import type { MouseEvent } from "react";
import { Link } from "react-router";

interface PaginationProps {
  page: number;
  pageCount: number;
  pathOf: (page: number) => string;
  onLinkClick: (event: MouseEvent, page: number) => void;
}

/** 첫 쪽, 마지막 쪽, 현재 쪽의 앞뒤만 남긴다. `null`은 건너뛴 자리다. */
export function visiblePages(page: number, pageCount: number): (number | null)[] {
  const result: (number | null)[] = [];
  for (let number = 1; number <= pageCount; number++) {
    const near = Math.abs(number - page) <= 1;
    // 한 쪽만 빠지면 줄임표 대신 그 번호를 쓴다.
    const fillsGap =
      (number === 2 && page === 4) || (number === pageCount - 1 && page === pageCount - 3);
    if (number === 1 || number === pageCount || near || fillsGap) result.push(number);
    else if (result.at(-1) !== null) result.push(null);
  }
  return result;
}

/** 링크를 그냥 눌렀는지. 새 탭이나 새 창으로 여는 동작이면 `false`다. */
export function isPlainClick(event: MouseEvent): boolean {
  return (
    event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
  );
}

const linkClass =
  "inline-flex min-h-11 min-w-11 items-center justify-center rounded-control px-3 text-label text-primary transition-colors hover:bg-surface aria-[current=page]:bg-primary aria-[current=page]:text-white";

export function Pagination({ page, pageCount, pathOf, onLinkClick }: PaginationProps) {
  const link = (target: number, label: string | number) => (
    <Link
      to={pathOf(target)}
      aria-current={target === page ? "page" : undefined}
      className={linkClass}
      onClick={(event) => onLinkClick(event, target)}
    >
      {label}
    </Link>
  );
  return (
    <nav aria-label="쪽 이동" className="flex items-center justify-center gap-2">
      {page > 1 && link(page - 1, "이전")}
      <p className="px-3 md:hidden">
        {page} / {pageCount}쪽
      </p>
      <ol className="hidden items-center gap-1 md:flex">
        {visiblePages(page, pageCount).map((number, index) => (
          <li key={number ?? `gap-${index}`}>
            {number === null ? <span className="px-2 text-muted">…</span> : link(number, number)}
          </li>
        ))}
      </ol>
      {page < pageCount && link(page + 1, "다음")}
    </nav>
  );
}
