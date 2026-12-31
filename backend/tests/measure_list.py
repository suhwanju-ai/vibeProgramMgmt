"""목록과 검색의 응답 시간 측정 (이슈 #25, PRD 11장: 프로그램 500개, 95%가 1초 이내).

pytest는 이 파일을 모으지 않는다. `backend/`에서 직접 실행한다.

    uv run python -m tests.measure_list                 # 조합마다 100번, 하나씩과 동시에 10개
    uv run python -m tests.measure_list --rounds 5      # 짧게

임의 이름의 데이터베이스에 프로그램 500개를 넣고, 운영처럼 `python -m app.serve`를 다른 프로세스로
띄워 실제 HTTP로 잰다. 끝나면 데이터베이스와 임시 폴더를 지운다. 한 조합이라도 95번째 백분위가
1초를 넘거나 응답이 틀리면 1로 끝난다. `--data-dir`은 임시 폴더를 만들 곳이다.
"""

import argparse
import math
import random
import socket
import subprocess
import sys
import tempfile
import time
import uuid
from collections import defaultdict
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import timedelta
from pathlib import Path

import httpx
from cryptography.fernet import Fernet
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.db import make_engine, make_session_factory
from app.models import (
    Category,
    Program,
    ProgramFavorite,
    ProgramFile,
    ProgramRepoCheck,
    ProgramSiteCheck,
    ProgramStats,
    ProgramStatus,
    ProgramTag,
    ProgramType,
    Tag,
    User,
    UserSession,
    Visibility,
    utcnow,
)
from app.security import hash_token, new_token
from tests.conftest import BACKEND_DIR, make_settings

PROGRAM_COUNT = 500
LIMIT_SECONDS = 1.0
ORIGIN = "https://portal.example.com"
COOKIE = "__Host-session"

SUBJECTS = (
    "사진 회의록 일정 재고 급여 출장 문서 번역 백업 설문 예약 메일 도서 자산 근태 견적".split()
)
ACTIONS = "정리 관리 검색 변환 요약 알림 분석 동기화 자동화 공유".split()
KINDS = "도구 서비스 앱 포털 봇 프로그램".split()
STACK = "Python FastAPI React TypeScript Rust Tauri Kotlin Swift MariaDB Go".split()
TAGS = [
    f"{first}{second}" for first in ("사내", "공용", "실험", "운영") for second in SUBJECTS[:10]
]
CATEGORIES = "업무 유틸리티 개발 인사 회계 교육 디자인 기타".split()
TYPES: tuple[ProgramType, ...] = ("website", "local", "app")
STATUSES: tuple[ProgramStatus, ...] = ("developing", "operating", "stopped")
VISIBILITIES: tuple[Visibility, ...] = ("public", "members", "private")

type Params = list[tuple[str, str | int | float | bool | None]]


def seed(session: Session) -> tuple[dict[str, str | None], str, list[str]]:
    """회원 30명과 프로그램 500개. 보는 사람마다의 세션 토큰, 분류 ID, 함께 쓰인 태그 2개를 준다."""
    pick = random.Random(25)
    admin = User(email="admin@example.com", password_hash="!", name="관리자", role="admin")
    owners = [
        User(email=f"m{number}@example.com", password_hash="!", name=f"회원 {number}")
        for number in range(30)
    ]
    for user in (admin, *owners):
        user.status = "active"
    owners[-1].status = "suspended"  # 정지된 소유자의 프로그램은 관리자에게만 보인다.
    categories = [Category(name=name, sort_order=index) for index, name in enumerate(CATEGORIES)]
    tags = [Tag(name=name) for name in TAGS]
    session.add_all([admin, *owners, *categories, *tags])
    session.flush()

    pair: list[str] = []
    now = utcnow()
    guide = "사용 방법을 자세히 적은 글입니다. 설치한 뒤 설정을 확인하세요.\n"
    for number in range(PROGRAM_COUNT):
        subject, action, kind = pick.choice(SUBJECTS), pick.choice(ACTIONS), pick.choice(KINDS)
        type_ = pick.choice(TYPES)
        changed = now - timedelta(minutes=pick.randrange(500_000))
        program = Program(
            owner_id=pick.choice(owners).id,
            category_id=pick.choice([*(item.id for item in categories), None]),
            name=f"{subject} {action} {kind} {number}",
            type=type_,
            summary=f"{pick.choice(SUBJECTS)} 자료를 모아 {action}하는 {kind}. 매일 하는 일을 줄임",
            description=guide * pick.randrange(20, 250),  # 약 700~9,000자
            features=[f"{pick.choice(SUBJECTS)} {pick.choice(ACTIONS)}" for _ in range(6)],
            usage_guide=guide * pick.randrange(100),
            install_guide="" if type_ == "website" else guide * pick.randrange(50),
            tech_stack=pick.sample(STACK, 4),
            version=f"1.{number % 20}.0",
            status=pick.choices(STATUSES, (3, 6, 1))[0],
            visibility=pick.choices(VISIBILITIES, (6, 2, 2))[0],
            website_url="https://example.com" if type_ == "website" else None,
            store_urls={"google_play": None, "app_store": None, "other": None},
            supported_os=[] if type_ == "website" else ["windows"],
            github_url=f"https://github.com/example/repo-{number}",
            created_at=changed,
            updated_at=changed,
        )
        session.add(program)
        session.flush()
        chosen = pick.sample(tags, pick.randrange(6))
        if len(chosen) > 1 and program.visibility == "public":
            pair = [tag.name for tag in chosen[:2]]
        session.add_all([ProgramTag(program_id=program.id, tag_id=tag.id) for tag in chosen])
        kinds = ["icon"] * (pick.random() < 0.7) + ["screenshot"] * pick.randrange(6)
        for order, file_kind in enumerate(kinds):
            session.add(
                ProgramFile(
                    program_id=program.id,
                    kind=file_kind,
                    original_name="",
                    stored_name=str(uuid.uuid4()),
                    size=100_000,
                    sha256=bytes(32),
                    sort_order=order,
                )
            )

        # 주기 확인의 기록. 다음 시각이 멀어 재는 동안 외부로 요청하지 않는다.
        later = now + timedelta(days=30)
        session.add(
            ProgramRepoCheck(
                program_id=program.id,
                github_url=program.github_url,
                changed_at=now if number % 4 == 0 else None,
                checked_at=now,
                next_check_at=later,
            )
        )
        if program.website_url:
            session.add(
                ProgramSiteCheck(
                    program_id=program.id,
                    website_url=program.website_url,
                    state=pick.choice(("up", "down", "blocked")),
                    state_since=now,
                    checked_at=now,
                    error_code="ADDRESS_INTERNAL",
                    next_check_at=later,
                )
            )
        # 절반은 아직 아무도 보지 않아 통계 행이 없다.
        if number % 2:
            session.add(ProgramStats(program_id=program.id, view_count=number, download_count=1))
        fans = pick.sample(owners[1:], pick.randrange(10))
        fans += [owners[0], admin] if number % 3 == 0 else []
        session.add_all([ProgramFavorite(user_id=user.id, program_id=program.id) for user in fans])

    tokens: dict[str, str | None] = {"방문자": None}
    for label, user in (("회원", owners[0]), ("관리자", admin)):
        token = new_token()
        expires = now + timedelta(days=1)
        session.add(UserSession(user_id=user.id, token_hash=hash_token(token), expires_at=expires))
        tokens[label] = token
    return tokens, str(categories[0].id), pair


def requests_to_measure(category_id: str, pair: list[str]) -> dict[str, tuple[str, Params]]:
    list_path, mine = "/api/programs", "/api/me/programs"
    combined: Params = [("q", "정리"), ("type", "local"), ("status", "operating"), ("sort", "name")]
    return {
        "목록": (list_path, []),
        "목록 마지막 쪽": (list_path, [("page", "13")]),
        "목록 100개씩": (list_path, [("size", "100")]),
        "이름순": (list_path, [("sort", "name")]),
        "검색 '정리'": (list_path, [("q", "정리")]),
        "검색 '회의록 요약'": (list_path, [("q", "회의록 요약")]),
        "검색 한 글자 '서'": (list_path, [("q", "서")]),
        "검색 결과 없음": (list_path, [("q", "없는프로그램이름")]),
        "검색 특수 문자 '%'": (list_path, [("q", "%")]),
        "종류+상태": (list_path, [("type", "website"), ("status", "operating")]),
        "분류": (list_path, [("category_id", category_id)]),
        "태그 1개": (list_path, [("tag", TAGS[0])]),
        "태그 2개": (list_path, [("tag", name) for name in pair]),
        "검색+종류+상태+이름순": (list_path, combined),
        "검색+분류+태그": (
            list_path,
            [("q", "자료"), ("category_id", category_id), ("tag", TAGS[2])],
        ),
        "접속 장애": (list_path, [("attention", "site_down")]),
        "점검 허용 대기": (list_path, [("attention", "site_blocked")]),
        "저장소 변경+검색": (list_path, [("attention", "repository_changed"), ("q", "정리")]),
        "내 프로그램 검색": (mine, [("q", "관리")]),
        "내 즐겨찾기": ("/api/me/favorites", []),
        "내 즐겨찾기 100개씩": ("/api/me/favorites", [("size", "100")]),
    }


@contextmanager
def running_server(env_file: Path, port: int, log: Path) -> Iterator[str]:
    command = [sys.executable, "-m", "app.serve", str(env_file), "--port", str(port)]
    with log.open("wb") as output:
        process = subprocess.Popen(command, cwd=BACKEND_DIR, stdout=output, stderr=output)
    url = f"http://127.0.0.1:{port}"
    try:
        deadline = time.monotonic() + 60
        while True:
            if process.poll() is not None or time.monotonic() > deadline:
                raise SystemExit(f"서버가 뜨지 않았습니다.\n{log.read_text('utf-8', 'replace')}")
            try:
                if httpx.get(f"{url}/api/health", timeout=2).is_success:
                    break
            except httpx.TransportError:
                time.sleep(0.2)
        yield url
    finally:
        process.terminate()
        process.wait(30)
        wait_until_closed(log)


def wait_until_closed(log: Path) -> None:
    """Windows에서는 .venv의 python.exe가 띄운 실제 서버가 조금 늦게 끝날 수 있다."""
    deadline = time.monotonic() + 10
    while True:
        try:
            log.unlink()
            return
        except PermissionError:
            if time.monotonic() > deadline:
                raise
            time.sleep(0.1)


def percentile(sorted_values: list[float], percent: int) -> float:
    """가장 가까운 순위. 보간하지 않는다."""
    return sorted_values[max(math.ceil(len(sorted_values) * percent / 100) - 1, 0)]


def measure(
    url: str,
    tokens: dict[str, str | None],
    targets: dict[str, tuple[str, Params]],
    rounds: int,
    workers: int,
) -> dict[tuple[str, str], tuple[int, list[float]]]:
    """모든 조합을 섞어 `workers`개씩 보낸다. 응답 본문까지 받은 시간을 잰다."""
    jobs = [
        (viewer, name)
        for viewer in tokens
        for name, (path, _) in targets.items()
        if tokens[viewer] or not path.startswith("/api/me/")
    ] * rounds
    random.Random(workers).shuffle(jobs)
    totals: defaultdict[tuple[str, str], set[int]] = defaultdict(set)
    times: defaultdict[tuple[str, str], list[float]] = defaultdict(list)

    def work(share: list[tuple[str, str]]) -> list[tuple[tuple[str, str], float, int]]:
        found = []
        with httpx.Client(base_url=url, timeout=60, trust_env=False) as client:
            for viewer, name in share:
                path, params = targets[name]
                token = tokens[viewer]
                headers = {"Cookie": f"{COOKIE}={token}"} if token else {}
                started = time.perf_counter()
                response = client.get(path, params=params, headers=headers)
                elapsed = time.perf_counter() - started
                if response.status_code != 200:
                    raise SystemExit(f"{viewer} {name}: {response.status_code} {response.text}")
                found.append(((viewer, name), elapsed, int(response.json()["total"])))
        return found

    with ThreadPoolExecutor(workers) as pool:
        for part in pool.map(work, [jobs[start::workers] for start in range(workers)]):
            for key, elapsed, total in part:
                times[key].append(elapsed)
                totals[key].add(total)

    # 빠르지만 틀린 답을 세지 않는다.
    for key, seen in totals.items():
        if len(seen) != 1:
            raise SystemExit(f"{key}: 결과 수가 요청마다 다릅니다. {seen}")
    if totals["관리자", "목록"] != {PROGRAM_COUNT}:
        raise SystemExit(f"관리자에게 보이는 수가 틀립니다: {totals['관리자', '목록']}")
    return {key: (next(iter(seen)), sorted(times[key])) for key, seen in totals.items()}


def report(
    times: dict[tuple[str, str], tuple[int, list[float]]], workers: int, seconds: float
) -> bool:
    everything = sorted(value for _, values in times.values() for value in values)
    print(f"\n동시에 {workers}개: 요청 {len(everything)}개, {len(everything) / seconds:.0f}개/초")
    print(f"{'p50':>8}{'p95':>8}{'최대':>7}  (ms)")

    def line(label: str, values: list[float]) -> None:
        shown = (percentile(values, 50), percentile(values, 95), values[-1])
        print("".join(f"{value * 1000:8.1f}" for value in shown) + f"  {label}")

    line("전체", everything)
    slowest = 0.0
    for (viewer, name), (total, values) in sorted(times.items()):
        slowest = max(slowest, percentile(values, 95))
        line(f"{viewer} · {name} (결과 {total}개)", values)
    passed = slowest <= LIMIT_SECONDS
    print(f"가장 느린 조합의 p95 {slowest * 1000:.1f}ms: {'통과' if passed else '실패'}")
    return passed


def main() -> None:
    parser = argparse.ArgumentParser(prog="python -m tests.measure_list")
    parser.add_argument("--rounds", type=int, default=100)
    parser.add_argument("--workers", type=int, nargs="+", default=[1, 10])
    parser.add_argument("--data-dir", type=Path)
    args = parser.parse_args()

    name = f"portal_perf_{uuid.uuid4().hex[:12]}"
    settings = make_settings(db_name=name)
    server = make_engine(make_settings(db_name="mysql"))
    with server.begin() as connection:
        version = connection.scalar(text("SELECT VERSION()"))
        connection.execute(text(f"CREATE DATABASE {name}"))
    engine = make_engine(settings)
    try:
        with tempfile.TemporaryDirectory(prefix="portal-perf-", dir=args.data_dir) as folder:
            values = {
                "PUBLIC_ORIGIN": ORIGIN,
                "ENCRYPTION_KEYS": Fernet.generate_key().decode(),
                "DB_HOST": settings.db_host,
                "DB_PORT": settings.db_port,
                "DB_NAME": name,
                "DB_USER": settings.db_user,
                "DB_PASSWORD": settings.db_password.get_secret_value(),
                "DATA_DIR": Path(folder).as_posix(),
                # 끄면 접속 장애 조건이 빠진다. 다음 확인이 30일 뒤라 외부로 요청하지 않는다.
                "BACKGROUND_CHECKS": "true",
            }
            env_file = Path(folder, "portal.env")
            lines = [f"{key}={value}\n" for key, value in values.items()]
            env_file.write_text("".join(lines), encoding="utf-8")
            with socket.create_server(("127.0.0.1", 0)) as free:
                port = free.getsockname()[1]
            with running_server(env_file, port, Path(folder, "server.log")) as url:
                with make_session_factory(engine).begin() as session:
                    tokens, category_id, pair = seed(session)
                targets = requests_to_measure(category_id, pair)
                print(f"MariaDB {version}, 프로그램 {PROGRAM_COUNT}개, 조합마다 {args.rounds}번")
                measure(url, tokens, targets, 1, 1)  # 첫 연결과 캐시를 채운다. 세지 않는다.
                passed = True
                for workers in args.workers:
                    started = time.perf_counter()
                    times = measure(url, tokens, targets, args.rounds, workers)
                    passed &= report(times, workers, time.perf_counter() - started)
    finally:
        engine.dispose()
        with server.begin() as connection:
            connection.execute(text(f"DROP DATABASE {name}"))
        server.dispose()
    if not passed:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
