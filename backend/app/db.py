"""연결 풀, 세션 설정, 트랜잭션 (TRD 5.1)."""

from collections.abc import Callable, Iterator
from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy import URL, Engine, create_engine
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session, sessionmaker

from app.config import Settings

LOCK_WAIT_TIMEOUT = 1205
DEADLOCK = 1213
DUPLICATE_ENTRY = 1062
MISSING_PARENT = 1452  # 외래 키가 가리키는 행이 없다
MAX_RETRIES = 2


def make_engine(settings: Settings) -> Engine:
    url = URL.create(
        "mariadb+pymysql",
        username=settings.db_user,
        password=settings.db_password.get_secret_value(),
        host=settings.db_host,
        port=settings.db_port,
        database=settings.db_name,
        query={"charset": "utf8mb4"},
    )
    return create_engine(
        url,
        pool_size=10,
        pool_pre_ping=True,
        pool_recycle=1800,
        isolation_level="READ COMMITTED",
        connect_args={"init_command": "SET time_zone = '+00:00', sql_mode = 'TRADITIONAL'"},
        hide_parameters=True,  # 오류 문구에 값이 섞이지 않게 한다.
    )


def make_session_factory(engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(engine, expire_on_commit=False)


def run_transaction[T](session: Session, work: Callable[[Session], T]) -> T:
    """`work`를 한 트랜잭션으로 실행하고, 교착 상태와 잠금 대기 초과면 처음부터 다시 한다.

    요청에서 읽기에 쓰던 세션(`SessionDep`)을 그대로 받는다. 세션을 새로 열면 한 요청이 연결을
    2개 잡아, 요청이 몰릴 때 서로 기다리다 연결 풀이 막힌다.

    먼저 앞선 읽기를 끝낸다. 그때까지 읽은 객체는 다시 쓸 때 DB에서 새로 읽고, 저장하지 않은
    변경은 버린다. `work`는 여러 번 실행될 수 있으므로 저장할 객체는 그 안에서 만들고,
    DB 밖의 일(외부 API, 파일, 메일)은 하지 않는다.
    """
    session.rollback()
    retries = 0
    while True:
        try:
            with session.begin():
                return work(session)
        except OperationalError as exc:
            code = exc.orig.args[0] if exc.orig and exc.orig.args else None
            if code not in (LOCK_WAIT_TIMEOUT, DEADLOCK) or retries == MAX_RETRIES:
                raise
            retries += 1


def get_session(request: Request) -> Iterator[Session]:
    """요청마다 하나인 세션. 읽기는 바로 쓰고, 쓰기는 `run_transaction`에 넘긴다.

    세션 하나는 연결을 최대 1개 쓴다. 라우터에서 다른 세션을 열지 않는다.
    """
    factory: sessionmaker[Session] = request.app.state.session_factory
    with factory() as session:
        yield session


SessionDep = Annotated[Session, Depends(get_session)]
