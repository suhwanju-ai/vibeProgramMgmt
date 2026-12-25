import { useEffect, useState } from "react";

/** 화면 자리만 비워 두고, 300ms가 넘으면 불러오는 중임을 알린다. */
export function LoadingScreen() {
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 300);
    return () => clearTimeout(timer);
  }, []);

  return (
    <p role="status" className="min-h-6 text-muted md:py-12">
      {slow && "불러오는 중…"}
    </p>
  );
}
