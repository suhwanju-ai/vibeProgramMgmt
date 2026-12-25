import { PageHeading } from "../components/PageHeading";
import { Panel } from "../components/Panel";
import { formatDate } from "../datetime";
import { type Me, roleNames, useSession } from "../features/auth/session";
import { GithubTokenPanel } from "../features/settings/GithubTokenPanel";

/** 고칠 수 없는 값이므로 입력란이 아니라 정의 목록으로 보여 준다. */
function AccountPanel({ me }: { me: Me }) {
  const items = [
    ["이름", me.name],
    ["이메일", me.email],
    ["역할", roleNames[me.role]],
    ["가입일", formatDate(me.created_at)],
  ];
  return (
    <Panel title="계정 정보">
      <dl className="flex flex-col gap-4">
        {items.map(([name, value]) => (
          <div key={name} className="md:flex md:gap-4">
            <dt className="shrink-0 text-label text-muted md:w-24">{name}</dt>
            <dd className="min-w-0">{value}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

export function SettingsPage() {
  const session = useSession();
  // RequireMember 아래에서만 연다.
  if (session.status !== "member") return null;

  return (
    <div className="flex max-w-settings flex-col gap-6">
      <PageHeading screenName="내 설정">내 설정</PageHeading>
      <GithubTokenPanel me={session.me} />
      <AccountPanel me={session.me} />
    </div>
  );
}
