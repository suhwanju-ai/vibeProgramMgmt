"""Ubuntu 배포 스크립트 (TRD 12.1). 서비스를 설치하는 시험은 여기서 하지 않는다."""

import io
import re
import subprocess
import sys
from pathlib import Path

import pytest
from dotenv import dotenv_values

from app.services.help import DOCUMENTS, MEMBER_GUIDE, OPERATOR_GUIDE
from tests.conftest import BACKEND_DIR

ROOT = BACKEND_DIR.parent
DEPLOY = ROOT / "deploy"
SCRIPTS = [
    path.relative_to(ROOT).as_posix()
    for folder in ("deploy", "scripts")
    for path in (ROOT / folder).rglob("*.sh")
]
LIBRARIES = {"deploy/ubuntu/common.sh", "scripts/common.sh"}  # 직접 실행하지 않는다.
BACKUP = "ExecStart=/opt/portal/app/deploy/ubuntu/backup.sh /srv/portal-backup"


def test_tools_have_the_same_versions_as_windows() -> None:
    """한쪽만 올리면 시험한 것과 다른 버전으로 운영하게 된다."""
    conf = (DEPLOY / "ubuntu" / "tools.conf").read_text(encoding="utf-8")
    ubuntu = dict(re.findall(r"^([a-z]+) (\S+)", conf, re.MULTILINE))
    psd1 = (DEPLOY / "windows" / "tools.psd1").read_text(encoding="utf-8-sig")
    windows = dict(re.findall(r"^ +([a-z]+) += @\{\s+Version = '(.+)'", psd1, re.MULTILINE))
    python = re.search(r"Python +=\s*'(.+)'", psd1)
    assert python
    del windows["winsw"]  # Ubuntu는 systemd를 쓴다.
    assert ubuntu == windows | {"python": python[1]}


@pytest.mark.skipif(sys.platform != "linux", reason="Ubuntu의 bash가 필요하다")
@pytest.mark.parametrize("script", sorted(set(SCRIPTS) - LIBRARIES))
def test_help_works_from_a_relative_path(script: str) -> None:
    """README는 저장소 폴더에서 상대 경로로 실행하게 한다."""
    found = subprocess.run(
        ["bash", script, "--help"], cwd=DEPLOY.parent, capture_output=True, text=True, check=True
    )
    assert script in found.stdout
    assert not found.stderr


def test_scripts_are_executable_and_use_lf_in_git() -> None:
    """Windows에서 더한 파일은 실행 비트가 없고, CRLF면 Ubuntu에서 실행되지 않는다."""
    listed = subprocess.run(
        ["git", "ls-files", "-s", "--eol", "--", "*.sh", "*.service", "*.timer"],
        cwd=ROOT,
        capture_output=True,
        text=True,
    )
    if listed.returncode:
        pytest.skip("git 저장소가 아니다")
    files = {}
    for line in listed.stdout.splitlines():
        entry, eol, path = line.split("\t")
        files[path] = (entry.split()[0], eol.startswith("i/lf"))
    assert set(SCRIPTS) <= set(files)
    for path, (mode, lf) in files.items():
        executable = path.endswith(".sh") and path not in LIBRARIES
        assert (mode, lf) == ("100755" if executable else "100644", True), path


@pytest.mark.skipif(sys.platform != "linux", reason="Ubuntu의 bash가 필요하다")
def test_scripts_read_portal_env_like_the_app(tmp_path: Path) -> None:
    text = (
        "# A=comment\nA=first\nA = last # 설명\nB='a b#c' # 설명\nC=\"x y\"\nD=a#b\n"
        "export E=value\nF=\nG=한글 <a@b.c>\r\nAA=other\nH=no-newline"
    )
    path = tmp_path / "portal.env"
    path.write_bytes(text.encode())
    expected = dotenv_values(stream=io.StringIO(text), interpolate=False)
    script = f'source "{DEPLOY}/ubuntu/common.sh"; env_value "$1" "$2"'
    for name in [*expected, "MISSING"]:
        found = subprocess.run(
            ["bash", "-c", script, "-", str(path), name], capture_output=True, text=True, check=True
        )
        assert found.stdout == (expected.get(name) or ""), name


@pytest.mark.skipif(sys.platform != "linux", reason="Ubuntu의 bash가 필요하다")
@pytest.mark.parametrize(
    ("commands", "unedited"),
    [
        (f"{BACKUP} --keep-days 14 --dir /opt/portal", True),
        (f"{BACKUP} --keep-days 14", True),  # 이전 README
        (BACKUP, True),
        (
            f"{BACKUP} --keep-days 14\nExecStart=/usr/bin/rsync -a /srv/portal-backup/ nas:/b/",
            False,
        ),
        (f"ExecStart=/usr/bin/true\n{BACKUP} --keep-days 14", False),
        (f"{BACKUP}\n{BACKUP}", False),
        (f"{BACKUP} --keep-days 14\nExecStartPost=/usr/bin/true", False),
        (f"{BACKUP} --keep-days 14\n ExecStart=/usr/bin/true", False),
        (f"{BACKUP} --keep-days 14 ; /usr/bin/true", False),
        (f"{BACKUP} \\\n  --keep-days 14", False),
        (BACKUP.replace("=", "=/usr/bin/nice ", 1), False),
        (BACKUP.replace("=", "=-", 1), False),
        ("ExecStart=/usr/local/bin/my-backup", False),
        ("", False),
    ],
)
def test_hand_edited_backup_unit_is_not_overwritten(
    tmp_path: Path, commands: str, unedited: bool
) -> None:
    """backup-timer.sh enable은 경로와 날수만 다른 단위만 바꾼다."""
    unit = (DEPLOY / "ubuntu" / "portal-backup.service").read_text(encoding="utf-8").rstrip()
    path = tmp_path / "portal-backup.service"
    path.write_text(
        re.sub("^ExecStart=.*$", lambda _: commands, unit, flags=re.M), encoding="utf-8"
    )
    script = f'source "{DEPLOY}/ubuntu/common.sh"; backup_unit_unedited "$1" "$2"'
    found = subprocess.run(
        ["bash", "-c", script, "-", str(path), unit], capture_output=True, text=True
    )
    assert (found.returncode, found.stderr) == (0 if unedited else 1, "")


@pytest.mark.skipif(sys.platform != "linux", reason="Ubuntu의 bash가 필요하다")
@pytest.mark.parametrize(
    ("setup", "message"),
    [
        ("CALLER_DIR=/nonexistent/gone", "지금 있는 폴더를 열 수 없습니다"),
        ("CALLER_DIR=", "지금 있는 폴더를 열 수 없습니다"),
        ("findmnt() { return 1; }", "드라이브의 종류를 확인하지 못했습니다"),
    ],
)
def test_backup_folder_stops_when_it_cannot_check(setup: str, message: str) -> None:
    """$(...) 안에서는 set -e가 꺼져 있다. 끝없이 돌거나 검사를 건너뛰지 않는다."""
    script = f'source "{DEPLOY}/ubuntu/common.sh"; {setup}; x=$(backup_folder b); echo "$x"'
    found = subprocess.run(["bash", "-c", script], capture_output=True, text=True, timeout=10)
    assert (found.returncode, found.stdout) == (1, "")
    assert f"오류: {message}" in found.stderr


def run_common(script: str, *arguments: str) -> str:
    """common.sh의 함수를 시험한다. 오류 문구도 함께 돌려준다."""
    found = subprocess.run(
        ["bash", "-c", f'source "{DEPLOY}/ubuntu/common.sh"; {script}', "-", *arguments],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        timeout=10,
    )
    return found.stdout


@pytest.mark.skipif(sys.platform != "linux", reason="Ubuntu의 bash가 필요하다")
@pytest.mark.parametrize(
    ("line", "services", "database"),
    [
        ("", "portal-db portal-app portal-caddy", "portal-db.service"),  # 이전 버전의 portal.env
        ("DB_EXTERNAL=off", "portal-db portal-app portal-caddy", "portal-db.service"),
        ("DB_EXTERNAL=on", "portal-app portal-caddy", "mariadb.service"),
    ],
)
def test_existing_mariadb_is_never_controlled(
    tmp_path: Path, line: str, services: str, database: str
) -> None:
    """이미 있는 MariaDB는 서비스 목록에 없고, 단위 파일도 켜게 하지 않는다(Wants)."""
    (tmp_path / "config").mkdir()
    (tmp_path / "config" / "portal.env").write_text(f"DB_PORT=3306\n{line}\n", encoding="utf-8")
    if "portal-db" in services:
        (tmp_path / "config" / "my.cnf").touch()
    external = line.endswith("on")
    script = (
        "systemctl() { echo systemctl $*; }; assert_external_db() { echo checked; }; "
        'ROOT=$1; load_db_mode; echo "${SERVICES[*]}"; start_database; '
        'fill_db_unit "$(<"$HERE/portal-app.service")"; '
        "echo; printf '%s\\n' \"${PERMISSIONS[@]}\""
    )
    lines = run_common(script, str(tmp_path)).splitlines()
    assert lines[:2] == [services, "checked" if external else "systemctl start portal-db"]
    assert ("Wants=" if external else "Wants=portal-db.service") in lines
    assert f"After=network.target {database}" in lines
    assert "{{DB" not in "".join(lines)
    own = {line.split()[0] for line in lines if line.endswith((" 600", " 640", " 700"))}
    assert ({"mysql", "config/my.cnf", "config/db-root.txt"} <= own) is not external
    assert "config/portal.env" in own


@pytest.mark.skipif(sys.platform != "linux", reason="Ubuntu의 bash가 필요하다")
@pytest.mark.parametrize(
    ("row", "error", "warning"),
    [
        ("11.4.7-MariaDB-ubu2004|16777216|OFF|MIXED|OFF|OFF|151|9|0|1", "", ""),
        ("10.11.2-MariaDB|16777216|1|ROW|0|0|151|9|0|1", "", ""),
        ("12.3.4-MariaDB|16777216|OFF|STATEMENT|OFF|OFF|151|9|0|1", "", ""),
        ("10.6.22-MariaDB|16777216|OFF|MIXED|OFF|OFF|151|9|0|1", "10.11 이상", ""),
        ("8.4.3|16777216|OFF|MIXED|OFF|OFF|151|9|0|1", "10.11 이상", ""),
        ("11.4.7-MariaDB|16777216|ON|STATEMENT|OFF|OFF|151|9|0|1", "binlog_format", ""),
        ("11.4.7-MariaDB|16777216|OFF|MIXED|ON|OFF|151|9|0|1", "read_only", ""),
        ("11.4.7-MariaDB|16777216|OFF|MIXED|OFF|ON|151|9|0|1", "require_secure_transport", ""),
        ("11.4.7-MariaDB|1048576|OFF|MIXED|OFF|OFF|151|9|0|1", "", "max_allowed_packet"),
        ("11.4.7-MariaDB|16777216|OFF|MIXED|OFF|OFF|151|140|0|1", "", "max_connections"),
        ("11.4.7-MariaDB|16777216|OFF|MIXED|OFF|OFF|151|9|10|1", "", "max_user_connections"),
        ("11.4.7-MariaDB|16777216|OFF|MIXED|OFF|OFF|151|9|0|2", "", "innodb_flush_log"),
        ("", "설정을 읽지 못했습니다", ""),
    ],
)
def test_settings_of_the_existing_mariadb(row: str, error: str, warning: str) -> None:
    """서버를 바꾸지 않고, 쓸 수 없는 설정이면 오류로, 나머지는 주의로 알린다."""
    script = 'row=$1; database() { [[ $row ]] && echo "$row"; }; external_db_settings "$2"'
    for kind, expected in (("오류", error), ("주의", warning)):
        found = run_common(script, row, kind)
        assert expected in found
        assert bool(found) == bool(expected), found


@pytest.mark.skipif(sys.platform != "linux", reason="Ubuntu의 bash가 필요하다")
def test_backup_unit_follows_the_kind_of_database(tmp_path: Path) -> None:
    """전용 DB에서 만든 예약 백업도 이미 있는 MariaDB로 바꾼 뒤 직접 고친 것으로 보지 않는다."""
    unit = tmp_path / "portal-backup.service"
    script = (
        'text=$(sed "s|^ExecStart=.*|$2|" "$HERE/portal-backup.service"); '
        'fill_db_unit "$text" >"$1"; echo >>"$1"; EXTERNAL_DB=1; text=$(fill_db_unit "$text"); '
        'grep ^After "$1"; grep ^After <<<"$text"; backup_unit_unedited "$1" "$text" && echo same'
    )
    lines = run_common(script, str(unit), f"{BACKUP} --keep-days 14").splitlines()
    assert lines == ["After=portal-db.service", "After=mariadb.service", "same"]


ENV = "CADDY_TLS={tls}\nCADDY_HTTP={http}\nPUBLIC_ORIGIN={origin}\n"
LOAD = 'load_config; echo "$ORIGIN_PORT|$CADDY_PORTS|$AUTO_HTTPS"'


@pytest.mark.skipif(sys.platform != "linux", reason="Ubuntu의 bash가 필요하다")
@pytest.mark.parametrize(
    ("origin", "tls", "http", "expected"),
    [
        ("https://portal.example.com", "", "", "443|80,443|"),
        ("https://portal.example.com:8443", "internal", "on", "8443|80,8443|"),
        (
            "https://portal.example.com:8443",
            "internal",
            "off",
            "8443|8443|auto_https disable_redirects",
        ),
        ("http://192.0.2.10:8443", "off", "on", "8443|8443|"),
        ("http://192.0.2.10:8443", "off", "off", "8443|8443|"),
        ("http://portal.example.com", "off", "", "80|80|"),
        ("http://192.0.2.10:8443", "internal", "off", "오류: PUBLIC_ORIGIN은 https://"),
        ("http://192.0.2.10:8443", "", "", "오류: PUBLIC_ORIGIN은 https://"),
        ("https://portal.example.com", "off", "", "오류: CADDY_TLS=off"),
    ],
)
def test_plain_http_is_an_explicit_choice(
    tmp_path: Path, origin: str, tls: str, http: str, expected: str
) -> None:
    (tmp_path / "config").mkdir()
    text = ENV.format(origin=origin, tls=tls, http=http)
    (tmp_path / "config" / "portal.env").write_text(text, encoding="utf-8")
    found = run_common(f"ROOT=$1; {LOAD}", str(tmp_path)).strip()
    assert found.startswith(expected) if expected.startswith("오류") else found == expected


@pytest.mark.skipif(sys.platform != "linux", reason="Ubuntu의 bash가 필요하다")
def test_install_writes_settings_missing_from_the_example(tmp_path: Path) -> None:
    path = tmp_path / "example"
    path.write_bytes("# A=설명\r\nA=\r\nB=keep\r\nC=last".encode())
    found = run_common(
        "declare -A values=([A]='x=y' [C]=new [DB_EXTERNAL]=on); fill_env_example \"$1\"",
        str(path),
    )
    assert found.splitlines() == ["# A=설명", "A=x=y", "B=keep", "C=new", "DB_EXTERNAL=on"]


@pytest.mark.skipif(sys.platform != "linux", reason="Ubuntu의 bash가 필요하다")
def test_lost_database_kind_is_not_guessed(tmp_path: Path) -> None:
    config = tmp_path / "config"
    config.mkdir()
    (config / "portal.env").write_text("DB_PORT=3306\n", encoding="utf-8")
    script = 'ROOT=$1; load_db_mode; echo "ok$EXTERNAL_DB"'
    assert "DB_EXTERNAL=on" in run_common(script, str(tmp_path))
    (config / "my.cnf").touch()  # DB_EXTERNAL이 없던 버전의 전용 DB
    assert run_common(script, str(tmp_path)).strip() == "ok"


def test_database_password_is_not_sent_as_sql() -> None:
    """서버의 쿼리 로그와 오류 문구에 남지 않게 해시만 보낸다."""
    script = (DEPLOY / "ubuntu" / "create-db.sh").read_text(encoding="utf-8")
    sql = script.split("<<SQL\n")[1].split("\nSQL\n")[0]
    assert "IDENTIFIED BY PASSWORD '$hash'" in sql
    assert "$password" not in sql
    assert not re.search(r"IF NOT EXISTS|IF EXISTS portal|OR REPLACE|DROP|SET GLOBAL", sql)


def test_both_builds_copy_the_help_documents() -> None:
    """앱이 읽는 이름과 자리가 두 스크립트와 같다. 원본은 저장소의 `documents/` 하나다."""
    assert DOCUMENTS == ROOT / "documents"
    bash = (DEPLOY / "ubuntu" / "common.sh").read_text(encoding="utf-8")
    assert f"for item in {MEMBER_GUIDE} {OPERATOR_GUIDE}; do" in bash
    assert 'cp "$source/documents/$item" "$new/documents"' in bash
    powershell = (DEPLOY / "windows" / "common.ps1").read_text(encoding="utf-8-sig")
    assert f"foreach ($item in '{MEMBER_GUIDE}', '{OPERATOR_GUIDE}')" in powershell
    assert 'Copy-Item "$Source\\documents\\$item" "$new\\documents"' in powershell
    # 화면 폴더에 사본이 있으면 로그인하지 않은 사람도 받을 수 있다.
    frontend = ROOT / "frontend"
    for folder in (frontend / "public", frontend / "src", BACKEND_DIR / "app"):
        assert not list(folder.rglob(OPERATOR_GUIDE))
