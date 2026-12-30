import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useBlocker } from "react-router";

import { ConfirmDialog } from "../components/ConfirmDialog";
import { ErrorScreen } from "../components/ErrorScreen";
import { useExpectHeading } from "../components/heading-focus";
import { LoadingScreen } from "../components/LoadingScreen";
import { Panel } from "../components/Panel";
import { AdminHeader } from "../features/admin/AdminHeader";
import { type Integrations, integrationsQuery } from "../features/admin/integrations";
import { LimitsForm } from "../features/admin/LimitsForm";
import { ModelDockForm } from "../features/admin/ModelDockForm";
import type { FormHandle } from "../features/admin/SaveNotice";
import { isSignedIn, useRecheckMember, useSession } from "../features/auth/session";

/** 두 양식은 따로 저장하지만, 라우터가 하나만 허용하므로 나가기 전의 질문은 여기서 함께 한다. */
function IntegrationsForms({ memberId, settings }: { memberId: string; settings: Integrations }) {
  const queryClient = useQueryClient();
  const modelDockRef = useRef<FormHandle>(null);
  const limitsRef = useRef<FormHandle>(null);
  const hasUnsavedInput = () =>
    [modelDockRef, limitsRef].some(({ current }) => current?.isDirty() ?? false);

  // 로그인이 끝나 옮길 때는 묻지 않는다. 키가 들어 있을 수 있으므로 입력은 버린다.
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      currentLocation.pathname !== nextLocation.pathname &&
      isSignedIn(queryClient) &&
      hasUnsavedInput(),
  );

  useEffect(() => {
    function handleBeforeUnload(event: BeforeUnloadEvent) {
      if (hasUnsavedInput()) event.preventDefault();
    }
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, []);

  return (
    <div className="flex flex-col gap-6">
      <AdminHeader
        title="연동과 한도 설정"
        description="자동 정리에 쓰는 ModelDock과 회원의 사용 한도를 정합니다."
      />
      <div className="flex max-w-settings flex-col gap-4">
        <Panel title="ModelDock 연결">
          <ModelDockForm ref={modelDockRef} memberId={memberId} settings={settings.modeldock} />
        </Panel>
        <Panel title="사용 한도">
          <LimitsForm ref={limitsRef} memberId={memberId} settings={settings.limits} />
        </Panel>
      </div>
      {blocker.state === "blocked" && (
        <ConfirmDialog
          title="저장하지 않고 나갈까요?"
          description="입력한 내용이 사라집니다."
          cancelLabel="계속 작성"
          confirmLabel="나가기"
          onConfirm={() => blocker.proceed()}
          onCancel={() => blocker.reset()}
        />
      )}
    </div>
  );
}

export function IntegrationsPage() {
  const session = useSession();
  const expectHeading = useExpectHeading();
  const { data, error, refetch } = useQuery(integrationsQuery);
  useRecheckMember();
  // RequireAdmin 아래에서만 연다.
  if (session.status !== "member") return null;

  if (data) return <IntegrationsForms memberId={session.me.id} settings={data} />;
  if (error) {
    return (
      <ErrorScreen
        error={error}
        onRetry={() => {
          expectHeading();
          void refetch();
        }}
      />
    );
  }
  return <LoadingScreen />;
}
