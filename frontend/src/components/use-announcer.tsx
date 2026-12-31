import { useState } from "react";

/** 눈에 보이는 변화를 낭독기에도 알리는, 화면에 보이지 않는 자리. `region`은 항상 그려 둔다. */
export function useAnnouncer() {
  const [announced, setAnnounced] = useState({ count: 0, message: "" });
  return {
    announce: (message: string) => setAnnounced(({ count }) => ({ count: count + 1, message })),
    region: (
      <div role="status" className="sr-only">
        {/* 같은 말이 이어져도 다시 읽히게 새로 그린다. */}
        {announced.message && <p key={announced.count}>{announced.message}</p>}
      </div>
    ),
  };
}
