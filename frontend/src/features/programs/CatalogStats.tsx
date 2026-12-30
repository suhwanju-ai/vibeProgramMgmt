import { useQuery } from "@tanstack/react-query";

import { StatCards } from "../../components/StatCards";
import { toSearch } from "./conditions";
import { programCountQuery, typeNames } from "./program";

/** 볼 수 있는 프로그램의 수. 검색 조건과 관계없다. */
export function CatalogStats({ isMember }: { isMember: boolean }) {
  const all = useQuery(programCountQuery());
  const website = useQuery(programCountQuery(toSearch({ type: "website" })));
  const local = useQuery(programCountQuery(toSearch({ type: "local" })));
  const app = useQuery(programCountQuery(toSearch({ type: "app" })));
  return (
    <StatCards
      label="프로그램 수"
      stats={[
        {
          label: isMember ? "등록된 프로그램" : "공개된 프로그램",
          icon: "grid",
          unit: "개",
          query: all,
        },
        { label: typeNames.website, icon: "globe", unit: "개", query: website },
        { label: typeNames.local, icon: "desktop", unit: "개", query: local },
        { label: typeNames.app, icon: "phone", unit: "개", query: app },
      ]}
    />
  );
}
