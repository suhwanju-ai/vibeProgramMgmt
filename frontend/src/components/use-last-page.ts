import { useEffect, useEffectEvent, useState } from "react";

interface ListPage {
  items: unknown[];
  total: number;
  page: number;
  size: number;
}

/**
 * 이 화면에서 처리한 항목이 빠져 쪽이 비면 마지막 쪽으로 옮긴다.
 * 주소로 직접 연 빈 쪽은 옮기지 않는다.
 */
export function useLastPage(
  data: ListPage | undefined,
  isPlaceholderData: boolean,
  goTo: (page: number) => void,
) {
  const [removed, setRemoved] = useState(false);
  const lastPage = data ? Math.ceil(data.total / data.size) : 0;
  const leaving =
    removed && data !== undefined && data.items.length === 0 && lastPage > 0 && lastPage < data.page;

  const leave = useEffectEvent(() => goTo(lastPage));
  useEffect(() => {
    if (leaving && !isPlaceholderData) leave();
  }, [leaving, isPlaceholderData, lastPage]);

  return {
    /** 옮기는 중. 빈 쪽의 안내를 잠깐 보여 주지 않게 한다. */
    leaving,
    markRemoved: () => setRemoved(true),
  };
}
