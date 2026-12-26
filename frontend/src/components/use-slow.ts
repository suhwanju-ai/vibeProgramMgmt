import { useEffect, useState } from "react";

/** 기다림이 300ms를 넘었는지. 금방 끝나면 `불러오는 중…`을 깜빡이지 않는다. */
export function useSlow(waiting: boolean): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setSlow(true), 300);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [waiting]);
  return waiting && slow;
}
