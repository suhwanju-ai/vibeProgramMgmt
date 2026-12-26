import { useQuery } from "@tanstack/react-query";
import { useParams } from "react-router";

import { isNotFound } from "../api/errors";
import { ErrorScreen } from "../components/ErrorScreen";
import { useExpectHeading } from "../components/heading-focus";
import { LoadingScreen } from "../components/LoadingScreen";
import { type Me, useRecheckMember, useSession } from "../features/auth/session";
import { programToEditQuery } from "../features/programs/program";
import { ProgramForm } from "../features/programs/ProgramForm";
import { ForbiddenPage } from "./ForbiddenPage";
import { NotFoundPage } from "./NotFoundPage";

function EditProgram({ me, id }: { me: Me; id: string }) {
  useRecheckMember();
  const expectHeading = useExpectHeading();
  const { data: program, error, refetch } = useQuery(programToEditQuery(id));

  if (program) {
    return program.can_edit ? (
      <ProgramForm memberId={me.id} storage={me.storage} program={program} />
    ) : (
      <ForbiddenPage />
    );
  }
  if (isNotFound(error)) return <NotFoundPage />;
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

export function EditProgramPage() {
  const { id = "" } = useParams();
  const session = useSession();
  // RequireMember 아래에서만 연다.
  if (session.status !== "member") return null;
  return <EditProgram key={id} me={session.me} id={id} />;
}
