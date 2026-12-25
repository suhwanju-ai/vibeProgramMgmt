import { useRouteError } from "react-router";

import { ErrorScreen } from "../components/ErrorScreen";

/** 화면 코드가 멈췄을 때. 상태를 믿을 수 없으므로 새로고침한다. */
export function CrashPage() {
  return <ErrorScreen error={useRouteError()} onRetry={() => window.location.reload()} />;
}
