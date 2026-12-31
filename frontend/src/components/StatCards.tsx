import type { UseQueryResult } from "@tanstack/react-query";

import { Icon, type IconName } from "./Icon";

export interface Stat {
  label: string;
  icon: IconName;
  /** 숫자 뒤의 단위. 글자로 된 값에는 없다. */
  unit?: string;
  query: Pick<UseQueryResult<number | string>, "data" | "isError">;
}

function StatValue({ unit, query: { data, isError } }: Stat) {
  if (data === undefined) {
    return (
      <span className="text-number text-muted">
        <span aria-hidden="true">–</span>
        <span className="sr-only">{isError ? "확인하지 못했습니다" : "불러오는 중"}</span>
      </span>
    );
  }
  if (typeof data === "string") return <span className="text-label leading-7.5">{data}</span>;
  return (
    <>
      <span className="font-number text-number">{data.toLocaleString("ko-KR")}</span>
      <span className="ml-1 text-caption text-muted">{unit}</span>
    </>
  );
}

/** 화면 위의 요약 숫자. 받지 못해도 아래 목록은 쓸 수 있으므로 알림을 띄우지 않는다. */
export function StatCards({ label, stats }: { label: string; stats: Stat[] }) {
  return (
    <section aria-label={label}>
      <dl className="grid grid-cols-2 gap-2 lg:grid-cols-4 lg:gap-3">
        {stats.map((stat) => (
          <div
            key={stat.label}
            className="rounded-panel border border-line bg-surface p-3 md:px-4.5 md:py-4"
          >
            <dt className="flex items-start justify-between gap-2 text-caption text-muted">
              {stat.label}
              <span className="-mb-3 grid size-8 shrink-0 place-items-center rounded-control bg-tile text-primary">
                <Icon name={stat.icon} className="size-4.5" />
              </span>
            </dt>
            <dd>
              <StatValue {...stat} />
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
