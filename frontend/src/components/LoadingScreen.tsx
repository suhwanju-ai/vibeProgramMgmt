import { useEffect, useState } from "react";
import { matchPath, useLocation } from "react-router";

/** 화면 자리만 비워 두고, 300ms가 넘으면 불러오는 중임을 알린다. */
export function LoadingScreen() {
  const { pathname } = useLocation();
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 300);
    return () => clearTimeout(timer);
  }, []);

  const isSettings = matchPath("/my/settings", pathname) !== null;

  return (
    <>
      <p role="status" className={`min-h-6 text-muted ${isSettings ? "" : "md:py-12"}`}>
        {slow && "불러오는 중…"}
      </p>
      {isSettings && (
        <div aria-hidden="true" className="mt-6 flex max-w-settings flex-col gap-6">
          <div className="h-96 rounded-panel border border-line bg-surface" />
          <div className="h-56 rounded-panel border border-line bg-surface" />
        </div>
      )}
    </>
  );
}
