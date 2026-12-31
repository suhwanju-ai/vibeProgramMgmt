import { useId } from "react";
import { Link } from "react-router";

import { textLinkClass } from "../../components/button-class";

interface AlertLink {
  label: string;
  count: number;
  to: string;
}

/** 목록 위의 `확인할 일` (6단계 UX 스펙 5.2). 1건 이상인 것만 보이고, 없으면 그리지 않는다. */
export function AlertSummary({ links }: { links: AlertLink[] }) {
  const id = useId();
  const shown = links.filter(({ count }) => count > 0);
  if (shown.length === 0) return null;
  return (
    <section
      aria-labelledby={id}
      className="flex flex-wrap items-center gap-x-5 rounded-panel border border-info bg-info-bg px-4 py-1.5"
    >
      <h2 id={id} className="text-label text-info">
        확인할 일
      </h2>
      <ul className="flex flex-wrap gap-x-5">
        {shown.map(({ label, count, to }) => (
          <li key={to}>
            <Link to={to} preventScrollReset className={textLinkClass}>
              {label} {count.toLocaleString("ko-KR")}건
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
