import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { type MouseEvent, useRef } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";

import { buttonClass } from "../../components/button-class";
import { isPlainClick, Pagination } from "../../components/Pagination";
import { RegionError } from "../../components/RegionError";
import { useAnnouncer } from "../../components/use-announcer";
import { useLastPage } from "../../components/use-last-page";
import { useListNotice } from "../../components/use-list-notice";
import { useRemovedFocus } from "../../components/use-removed-focus";
import { useSlow } from "../../components/use-slow";
import { parsePage, programsPath } from "./conditions";
import { favoriteMessages, favoritesPath, favoritesQuery, type FavoriteResult } from "./favorites";
import { GoneAlert } from "./GoneAlert";
import { cardGridClass, CardPlaceholders, ProgramCard } from "./ProgramCard";

/** 즐겨찾기한 프로그램의 카드와 쪽 이동 (5단계 UX 스펙 3.2). 검색과 조건은 없다. */
export function FavoriteList() {
  const [searchParams] = useSearchParams();
  const page = parsePage(searchParams);
  const navigate = useNavigate();
  const resultRef = useRef<HTMLParagraphElement>(null);
  const { announce, region } = useAnnouncer();
  const notice = useListNotice("favorites");

  const query = useQuery({ ...favoritesQuery(page), placeholderData: keepPreviousData });
  const { data, isPending, isError, isPlaceholderData } = query;
  const slow = useSlow(isPending || isPlaceholderData || (isError && query.isFetching));
  const { leaving, markRemoved } = useLastPage(data, isPlaceholderData, (lastPage) => {
    void navigate(favoritesPath(lastPage), { replace: true, preventScrollReset: true });
  });

  const focusResult = () => resultRef.current?.focus({ preventScroll: true });
  const focusProps = useRemovedFocus(data?.items, focusResult);

  function follow(event: MouseEvent, target: number) {
    if (!isPlainClick(event)) return;
    event.preventDefault();
    notice.clear();
    void navigate(favoritesPath(target), { preventScrollReset: true });
    focusResult();
    resultRef.current?.scrollIntoView({ block: "start" });
  }

  function onFavorite(result: FavoriteResult) {
    if (result !== "added") markRemoved();
    if (result === "gone") {
      notice.show({ message: favoriteMessages.gone });
    } else {
      notice.clear();
      announce(favoriteMessages[result]);
    }
  }

  function describeResult(): string {
    if (slow) return "불러오는 중…";
    if (!data || leaving) return "";
    if (data.items.length > 0) {
      // 끈 카드는 다시 켤 수 있게 남겨 두지만 수에서는 뺀다.
      const removed = data.items.filter(({ is_favorite }) => !is_favorite).length;
      return `프로그램 ${(data.total - removed).toLocaleString("ko-KR")}개`;
    }
    return data.total > 0
      ? "이 쪽에는 프로그램이 없습니다."
      : "즐겨찾기한 프로그램이 없습니다.";
  }

  return (
    <div className="flex flex-col gap-4">
      {notice.notice && <GoneAlert>{notice.notice.message}</GoneAlert>}
      <p ref={resultRef} role="status" tabIndex={-1} className="min-h-6 scroll-mt-4 text-label">
        {describeResult()}
      </p>
      {isPending && <CardPlaceholders />}
      {!data && isError && (
        <RegionError
          key={query.errorUpdateCount}
          error={query.error}
          onRetry={() => {
            focusResult();
            void query.refetch();
          }}
        />
      )}
      {data && !leaving && (
        <div aria-busy={isPlaceholderData} className="flex flex-col gap-6">
          {data.items.length > 0 && (
            <ul aria-label="프로그램" className={cardGridClass} {...focusProps}>
              {data.items.map((program) => (
                <ProgramCard
                  key={program.id}
                  program={program}
                  showVisibility
                  mine={false}
                  // 이 목록은 태그로 거를 수 없으므로 전체 목록으로 간다.
                  tagPath={(tag) => programsPath({ tags: [tag] })}
                  onFavorite={onFavorite}
                />
              ))}
            </ul>
          )}
          {data.items.length === 0 && data.total > 0 && (
            <div>
              <Link
                to={favoritesPath()}
                className={buttonClass("secondary")}
                onClick={(event) => follow(event, 1)}
              >
                첫 쪽으로
              </Link>
            </div>
          )}
          {data.total === 0 && data.items.length === 0 && (
            <div className="flex flex-col items-start gap-4">
              <p className="text-muted">프로그램 카드의 별을 누르면 여기에 모입니다.</p>
              <Link to="/" className={buttonClass("primary")}>
                프로그램 둘러보기
              </Link>
            </div>
          )}
          {data.items.length > 0 && data.total > data.size && (
            <Pagination
              page={data.page}
              pageCount={Math.ceil(data.total / data.size)}
              pathOf={favoritesPath}
              onLinkClick={follow}
            />
          )}
        </div>
      )}
      {region}
    </div>
  );
}
