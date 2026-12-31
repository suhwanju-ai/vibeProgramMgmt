import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { ApiError, isOutcomeUnknown } from "../../api/errors";
import {
  assertSameMember,
  isCurrentMember,
  recheckMember,
  type Storage,
} from "../auth/session";
import {
  checkFiles,
  describeFailure,
  filesOf,
  inUploadOrder,
  type PickedFile,
  type Problem,
  type ProgramFiles,
  withFile,
  withoutFile,
} from "./file-rules";
import {
  fetchProgram,
  type FileKind,
  type Program,
  type ProgramFile,
  programsKey,
  storeSavedProgram,
  uploadProgramFile,
} from "./program";

export type UploadState =
  | { status: "waiting" }
  | { status: "uploading"; percent: number }
  /** 다 보냈거나 결과를 몰라 서버의 답을 확인하는 중 */
  | { status: "checking" }
  | { status: "done" }
  | { status: "stopped" }
  | ({ status: "failed" } & Problem);

export interface Upload extends PickedFile {
  state: UploadState;
  /** 보냈지만 결과를 몰랐을 때, 보내기 전에 있던 파일. 다시 올리기 전에 저장됐는지 확인한다. */
  before?: ReadonlySet<string>;
  /** 보내기 전의 검사에서 개수나 용량에 걸렸는지. 앞의 파일이 거절되면 풀릴 수 있다. */
  held?: boolean;
}

const isActive = ({ state }: Upload) =>
  state.status === "waiting" || state.status === "uploading" || state.status === "checking";

/** 올리지 못했지만 다시 하면 될 수 있는 파일. 올리는 중인 것도 넣는다. */
const isUnfinished = ({ state }: Upload) =>
  state.status !== "done" && (state.status !== "failed" || state.retryable);

let lastKey = 0;
export const makePicks = (kind: FileKind, files: File[]): PickedFile[] =>
  files.map((file) => ({ key: ++lastKey, kind, file }));

interface Options {
  memberId: string;
  storage: Storage;
  /** 수정할 프로그램. 등록이면 `start`로 정한다. */
  program: Program | undefined;
}

const noFiles: ProgramFiles = { icon: null, screenshots: [], installers: [] };

/** 프로그램의 파일과, 하나씩 차례로 올리는 대기열. 화면을 떠나면 올리기를 멈춘다. */
export function useProgramFiles({ memberId, storage, program }: Options) {
  const queryClient = useQueryClient();

  // 올리는 동안에는 다시 그리기를 기다리지 않고 최신 값을 읽어야 하므로 ref에도 둔다.
  const target = useRef(program);
  const storageRef = useRef(storage);
  useLayoutEffect(() => {
    storageRef.current = storage;
  });
  const filesRef = useRef<ProgramFiles>(program ?? noFiles);
  const [files, setFilesState] = useState(filesRef.current);
  const uploadsRef = useRef<Upload[]>([]);
  const [previousInstallers, setPreviousInstallers] = useState(
    program?.previous_installer_count ?? 0,
  );
  const [uploads, setUploadsState] = useState<Upload[]>([]);
  const [announcement, setAnnouncement] = useState("");

  const running = useRef(false);
  const alive = useRef(true);
  const refreshes = useRef(0);
  const current = useRef<{ key: number; controller: AbortController }>(undefined);
  /** 이번에 함께 올리는 파일. `3개 중 1개`를 센다. */
  const batch = useRef(new Set<number>());
  /** 이 화면에서 올린 것으로 확인한 파일 ID */
  const claimed = useRef(new Set<string>());

  function setFiles(next: ProgramFiles) {
    filesRef.current = next;
    setFilesState(next);
  }
  function setUploads(next: Upload[]) {
    uploadsRef.current = next;
    setUploadsState(next);
  }
  function update(key: number, change: Partial<Upload>) {
    setUploads(
      uploadsRef.current.map((upload) =>
        upload.key === key ? { ...upload, ...change } : upload,
      ),
    );
  }

  /** 올릴 때도 다른 변경 요청처럼 실행해 로그인이 끝난 것을 같은 곳에서 처리한다. */
  const { mutateAsync } = useMutation({
    mutationFn: async ({
      upload: { key, kind, file },
      signal,
      onRequest,
    }: {
      upload: Upload;
      signal: AbortSignal;
      onRequest: () => void;
    }) => {
      await assertSameMember(queryClient, memberId);
      signal.throwIfAborted();
      onRequest();
      let shown = 0;
      return uploadProgramFile(target.current!.id, kind, file, {
        signal,
        onProgress: (sentBytes) => {
          // 화면 전체를 다시 그리므로 보이는 값이 바뀔 때만 알린다.
          const percent = Math.min(100, Math.floor((sentBytes / file.size) * 100));
          if (percent === shown) return;
          shown = percent;
          update(key, { state: { status: "uploading", percent } });
        },
        onSent: () => update(key, { state: { status: "checking" } }),
      });
    },
  });

  /** 최신 상세를 받아 파일 목록과 상세의 캐시를 바꾼다. 받지 못하면 `undefined`다. */
  async function refresh(): Promise<Program | undefined> {
    const order = ++refreshes.current;
    let latest: Program;
    try {
      latest = await fetchProgram(queryClient, target.current!.id);
    } catch {
      return undefined;
    }
    if (!isCurrentMember(queryClient, memberId)) return undefined;
    // 그 뒤에 다시 부른 것이 있으면 이 내용은 옛것일 수 있다.
    if (order === refreshes.current) {
      setFiles(latest);
      setPreviousInstallers(latest.previous_installer_count);
      storeSavedProgram(queryClient, memberId, latest);
    }
    return latest;
  }

  /** 파일이 바뀐 것을 화면에 바로 반영하고, 상세와 용량을 다시 부른다. */
  function applyChange(next: ProgramFiles) {
    if (!isCurrentMember(queryClient, memberId)) return;
    setFiles(next);
    void queryClient.invalidateQueries({ queryKey: programsKey, refetchType: "none" });
    recheckMember(queryClient);
    void refresh();
  }

  /** 결과를 모르는 파일이 저장됐는지 찾는다. 새로 생긴 같은 종류의 파일이면 그 파일로 본다. */
  async function findStored({ kind, file }: Upload, before: ReadonlySet<string>) {
    const latest = await refresh();
    if (!latest) return undefined;
    return filesOf(latest, kind).find(
      ({ id, size }) =>
        !before.has(id) &&
        !claimed.current.has(id) &&
        // 설치 파일은 원본 그대로 저장한다. 이미지는 크기가 달라진다.
        (kind !== "installer" || size === file.size),
    );
  }

  function complete({ key }: Upload, stored: ProgramFile) {
    claimed.current.add(stored.id);
    applyChange(withFile(filesRef.current, stored));
    if (!alive.current) return;
    update(key, { state: { status: "done" }, before: undefined });
    const done = uploadsRef.current.filter(
      (upload) => batch.current.has(upload.key) && upload.state.status === "done",
    ).length;
    setAnnouncement(`${batch.current.size}개 중 ${done}개를 올렸습니다.`);
  }

  const check = (picks: PickedFile[]) =>
    checkFiles(picks, {
      storage: storageRef.current,
      isOwner: target.current!.is_owner,
      files: filesRef.current,
    });

  /** 개수나 용량에 걸렸던 파일 중 이제 올릴 수 있는 것을 대기열에 넣고 그 수를 준다. */
  function releaseHeld(): number {
    const active = uploadsRef.current.filter(isActive);
    const held = uploadsRef.current.filter((upload) => upload.held);
    const problems = check([...active, ...held]).slice(active.length);
    const released = new Set(
      held.filter((_, index) => !problems[index]).map((upload) => upload.key),
    );
    setUploads(
      uploadsRef.current.map((upload) =>
        released.has(upload.key)
          ? { ...upload, state: { status: "waiting" }, held: false }
          : upload,
      ),
    );
    released.forEach((key) => batch.current.add(key));
    return released.size;
  }

  function fail({ key, kind, file }: Upload, error: unknown) {
    const { stops, ...problem } = describeFailure(error);
    setUploads(
      uploadsRef.current.map((upload) => {
        if (upload.key === key) return { ...upload, state: { status: "failed", ...problem } };
        const stopped =
          upload.state.status === "waiting" &&
          (stops === "all" || (stops === "same-kind" && upload.kind === kind));
        return stopped ? { ...upload, state: { status: "stopped" } } : upload;
      }),
    );
    // 거절된 파일이 올라간다고 보고 걸렀던 파일을 다시 검사한다.
    const released = problem.retryable ? 0 : releaseHeld();
    setAnnouncement(
      `${file.name} 파일을 올리지 못했습니다. ${problem.reason}${released > 0 ? ` 파일 ${released}개를 이어서 올립니다.` : ""}`,
    );
  }

  async function send(upload: Upload) {
    const { key, kind, file } = upload;
    const controller = new AbortController();
    current.current = { key, controller };

    if (upload.before) {
      update(key, { state: { status: "checking" } });
      const stored = await findStored(upload, upload.before);
      if (stored) return complete(upload, stored);
      if (!alive.current) return;
    }

    const before = upload.before ?? new Set(filesOf(filesRef.current, kind).map(({ id }) => id));
    let requested = false;
    update(key, { state: { status: "uploading", percent: 0 } });
    try {
      const stored = await mutateAsync({
        upload,
        signal: controller.signal,
        onRequest: () => (requested = true),
      });
      complete(upload, stored);
    } catch (error) {
      if (!alive.current) return;
      const cancelled = controller.signal.aborted;
      // 응답만 잃고 저장은 됐을 수 있다.
      if (requested && (cancelled || isOutcomeUnknown(error))) {
        update(key, { state: { status: "checking" }, before });
        const stored = await findStored(upload, before);
        if (stored) return complete(upload, stored);
        if (!alive.current) return;
      }
      if (cancelled) {
        update(key, { state: { status: "stopped" } });
        setAnnouncement(`${file.name} 파일을 올리지 않았습니다.`);
        return;
      }
      fail(upload, error);
      // 화면이 아는 파일이나 용량이 서버와 달랐을 수 있다. 로그인이 끝난 것은 다른 곳에서 처리한다.
      if (error instanceof ApiError && error.status >= 403 && error.status < 500) {
        recheckMember(queryClient);
        void refresh();
      }
    }
  }

  async function run() {
    if (running.current) return;
    running.current = true;
    try {
      let next: Upload | undefined;
      while ((next = uploadsRef.current.find(({ state }) => state.status === "waiting"))) {
        await send(next);
      }
    } finally {
      running.current = false;
      current.current = undefined;
    }
  }

  /** 새로 올리기 시작하면 앞에서 끝난 것은 세지 않는다. */
  function joinBatch(keys: number[]) {
    if (!uploadsRef.current.some(isActive)) batch.current = new Set();
    keys.forEach((key) => batch.current.add(key));
  }

  /** 검사를 통과한 파일을 올린다. 걸린 파일은 이유와 함께 목록에 남긴다. */
  function enqueue(picks: (PickedFile & Partial<Upload>)[], others: Upload[]) {
    const active = others.filter(isActive);
    const problems = check([...active, ...picks]).slice(active.length);
    const added = picks.map((pick, index): Upload => {
      const problem = problems[index];
      return {
        ...pick,
        state: problem ? { status: "failed", ...problem } : { status: "waiting" },
        held: problem?.retryable,
      };
    });
    const waiting = added.filter(isActive);
    joinBatch(waiting.map(({ key }) => key));
    setUploads([...others, ...added]);
    setAnnouncement(
      [
        ...added.flatMap(({ file, state }) =>
          state.status === "failed"
            ? `${file.name} 파일은 올리지 않습니다. ${state.reason}`
            : [],
        ),
        ...(waiting.length > 0 ? [`파일 ${waiting.length}개를 올리기 시작했습니다.`] : []),
      ].join(" "),
    );
    void run();
  }

  /** 고른 파일을 바로 올린다. */
  function add(kind: FileKind, picked: File[]) {
    const others = uploadsRef.current.filter(
      (upload) =>
        upload.state.status !== "done" &&
        // 아이콘은 하나뿐이므로 보내기 전이거나 실패한 앞의 것을 대신한다.
        (kind !== "icon" ||
          upload.kind !== "icon" ||
          (isActive(upload) && upload.state.status !== "waiting")),
    );
    enqueue(makePicks(kind, picked), others);
  }

  /** 방금 등록한 프로그램에 고른 파일을 올린다. */
  function start(created: Program, picks: PickedFile[]) {
    target.current = created;
    setFiles(created);
    enqueue(inUploadOrder(picks), []);
  }

  function retry(key: number) {
    const upload = uploadsRef.current.find((other) => other.key === key);
    if (!upload || isActive(upload)) return;
    // 자리를 지키게 검사는 목록에서 뺀 채로 하고 순서는 되돌린다.
    const order = uploadsRef.current.map((other) => other.key);
    enqueue(
      [upload],
      uploadsRef.current.filter((other) => other.key !== key),
    );
    setUploads(
      [...uploadsRef.current].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key)),
    );
  }

  /** 올리는 중인 파일을 멈춘다. */
  function cancel(key: number) {
    if (current.current?.key === key) current.current.controller.abort();
  }

  /** 올리는 중이 아닌 파일을 목록에서 뺀다. */
  function remove(key: number) {
    const upload = uploadsRef.current.find((other) => other.key === key);
    if (!upload || (isActive(upload) && upload.state.status !== "waiting")) return;
    batch.current.delete(key);
    setUploads(uploadsRef.current.filter((other) => other.key !== key));
  }

  function stopAll() {
    setUploads(
      uploadsRef.current.map((upload) =>
        upload.state.status === "waiting"
          ? { ...upload, state: { status: "stopped" } }
          : upload,
      ),
    );
    current.current?.controller.abort();
  }

  /** 서버에서 지워진 파일을 목록에서 뺀다. */
  function drop(id: string) {
    applyChange(withoutFile(filesRef.current, id));
    // 지운 파일 아래에 `올렸습니다.`가 남지 않게 한다.
    setUploads(uploadsRef.current.filter(({ state }) => state.status !== "done"));
  }

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      // ref만 읽으므로 처음 만든 함수를 써도 된다.
      stopAll();
    };
  }, []);

  return {
    files,
    /** 이전 버전에 남아 있는 설치 파일의 수 */
    previousInstallers,
    uploads,
    announcement,
    /** 그리는 중이 아닐 때도 최신 값이다. */
    latestFiles: () => filesRef.current,
    /** 올리는 중이거나 기다리는 파일이 있는지 */
    isUploading: () => uploadsRef.current.some(isActive),
    hasUnfinished: () => uploadsRef.current.some(isUnfinished),
    add,
    start,
    retry,
    cancel,
    remove,
    stopAll,
    refresh,
    drop,
  };
}

export type ProgramFilesControl = ReturnType<typeof useProgramFiles>;
