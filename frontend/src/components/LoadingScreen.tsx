import { matchPath, useLocation } from "react-router";

import { useSlow } from "./use-slow";

/** 데이터나 파일을 기다리는 동안 자리를 비워 둘 패널의 높이. 위에서부터 처음 맞는 것을 쓴다. */
const placeholders: [path: string, heights: string[]][] = [
  ["/my/settings", ["h-96", "h-56"]],
  ["/admin/categories", ["h-72", "h-96"]],
  ["/admin/integrations", ["h-160", "h-72"]],
  ["/programs/new", ["h-96", "h-56"]],
  ["/programs/:id/edit", ["h-96", "h-56"]],
  ["/programs/:id/reimport", ["h-56"]],
  ["/programs/:id/versions/new", ["h-96"]],
  ["/programs/:id", ["h-40", "h-72"]],
];

/** 화면 자리만 비워 두고, 300ms가 넘으면 불러오는 중임을 알린다. */
export function LoadingScreen() {
  const { pathname } = useLocation();
  const slow = useSlow(true);

  const heights = placeholders.find(([path]) => matchPath(path, pathname))?.[1];

  return (
    <>
      <p role="status" className={`min-h-6 text-muted ${heights ? "" : "md:py-12"}`}>
        {slow && "불러오는 중…"}
      </p>
      {heights && (
        <div aria-hidden="true" className="mt-6 flex max-w-settings flex-col gap-6">
          {heights.map((height) => (
            <div key={height} className={`${height} rounded-panel border border-line bg-surface`} />
          ))}
        </div>
      )}
    </>
  );
}
