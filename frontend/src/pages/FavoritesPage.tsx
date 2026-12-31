import { useLocation } from "react-router";

import { PageHeader } from "../components/PageHeader";
import { PageHeading } from "../components/PageHeading";
import { useRecheckMember } from "../features/auth/session";
import { FavoriteList } from "../features/programs/FavoriteList";

/** 즐겨찾기 (5단계 UX 스펙 3.2). RequireMember 아래에서만 연다. */
export function FavoritesPage() {
  const { search } = useLocation();
  useRecheckMember(search);
  return (
    <div className="flex flex-col gap-6">
      <PageHeader eyebrow="YOUR FAVORITES" description="최근에 추가한 순서로 보여 줍니다.">
        <PageHeading screenName="즐겨찾기">즐겨찾기</PageHeading>
      </PageHeader>
      <FavoriteList />
    </div>
  );
}
