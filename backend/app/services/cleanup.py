"""24시간이 지난 삭제 파일과 `tmp/` 파일, 30일이 지난 자동 정리 작업의 정리.

2단계 API 계약 5.4, 3단계 5.3, TRD 7.1, 9.2.
"""

import logging
import threading
import time
from datetime import timedelta
from pathlib import Path

from sqlalchemy import delete, select
from sqlalchemy.orm import Session, sessionmaker

from app.db import run_transaction
from app.models import DeletedFile, utcnow
from app.services.importer import delete_old_imports
from app.services.storage import files_dir, tmp_dir

# 백업은 DB를 먼저, 파일을 나중에 복사한다. 그사이 지운 파일이 사라지지 않게 남겨 두는 시간이다.
KEEP = timedelta(hours=24)
INTERVAL_SECONDS = 24 * 3600
RETRY_SECONDS = 3600
SHUTDOWN_WAIT_SECONDS = 5

logger = logging.getLogger(__name__)


def clean_deleted_files(session: Session, data_dir: Path) -> bool:
    """파일을 지운 뒤에 기록을 지운다. 지우지 못한 파일은 기록이 남아 다음에 다시 지운다."""
    names = session.scalars(
        select(DeletedFile.stored_name).where(DeletedFile.deleted_at < utcnow() - KEEP)
    ).all()
    session.rollback()  # 파일을 지우는 동안 DB 연결을 잡고 있지 않는다.
    directory = files_dir(data_dir)
    if names and not directory.is_dir():
        # 디스크가 연결되지 않았으면 모든 파일이 없어 보인다. 기록을 지우면 파일이 영영 남는다.
        logger.error("file cleanup skipped: files directory is missing")
        return False
    removed = [name for name in names if _unlink(directory / name)]
    if removed:
        statement = delete(DeletedFile).where(DeletedFile.stored_name.in_(removed))
        run_transaction(session, lambda session: session.execute(statement).close())
    return len(removed) == len(names)


def clean_tmp_files(data_dir: Path) -> bool:
    """서버가 멈추는 등으로 남은 파일. 올리는 중인 파일은 계속 쓰므로 수정 시각이 새롭다."""
    directory = tmp_dir(data_dir)
    if not directory.is_dir():  # 아직 올린 파일이 없다.
        return True
    limit = time.time() - KEEP.total_seconds()
    done = True
    for path in directory.iterdir():
        try:
            old = path.is_file() and path.stat().st_mtime < limit
        except FileNotFoundError:  # 올리기가 끝나 방금 옮겨졌다.
            continue
        if old:
            done = _unlink(path) and done
    return done


def _unlink(path: Path) -> bool:
    try:
        path.unlink(missing_ok=True)
    except OSError:
        logger.exception("file cleanup failed: %s", path.name)
        return False
    return True


class FileCleaner:
    """시작할 때와 그 뒤 하루에 한 번 정리하는 스레드. 앱마다 하나다.

    지우지 못한 것이 있으면 1시간 뒤에 다시 한다.
    """

    def __init__(self, session_factory: sessionmaker[Session], data_dir: Path) -> None:
        self._session_factory = session_factory
        self._data_dir = data_dir
        self._closed = threading.Event()
        self._thread = threading.Thread(target=self._work, name="file-cleanup", daemon=True)
        self._thread.start()

    def _work(self) -> None:
        while True:
            done = self.run_once()
            if self._closed.wait(INTERVAL_SECONDS if done else RETRY_SECONDS):
                return

    def run_once(self) -> bool:
        """하나가 실패해도 나머지는 한다."""
        done = True
        try:
            done = clean_tmp_files(self._data_dir)
        except Exception:
            logger.exception("tmp cleanup failed")
            done = False
        try:
            with self._session_factory() as session:
                done = clean_deleted_files(session, self._data_dir) and done
        except Exception:
            logger.exception("file cleanup failed")
            done = False
        try:
            with self._session_factory() as session:
                delete_old_imports(session)
        except Exception:
            logger.exception("import cleanup failed")
            done = False
        return done

    def close(self) -> None:
        self._closed.set()
        self._thread.join(SHUTDOWN_WAIT_SECONDS)
