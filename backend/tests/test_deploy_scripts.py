"""백업, 복원, 설치 스크립트가 데이터를 잃을 수 있는 상황에서 멈추는지 (TRD 12.3).

`deploy/windows`의 사본을 실행한다. 서비스, DB, 앱 명령은 부른 것만 적는 대역으로 바꾸므로 관리자
권한이 필요 없고 이 컴퓨터의 서비스와 예약 작업을 건드리지 않는다. 실제 DB와 파일로 하는 백업과
복원은 여기서 보지 않는다.
"""

import base64
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import uuid
from datetime import datetime, timedelta
from pathlib import Path

import pytest

from tests.conftest import BACKEND_DIR

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell 5.1이 필요하다")

SCRIPTS = BACKEND_DIR.parent / "deploy" / "windows"
README = BACKEND_DIR.parent / "README.md"
INSTALL_DIR_RULE = r"^[A-Za-z]:\\[A-Za-z0-9_-]+$"
DUMP = "INSERT INTO `alembic_version` VALUES\n('0012');\n-- Dump completed on 2026-12-28\n"
NAME = str(uuid.uuid4())
GUESTS = "*S-1-5-32-546"  # 관리자가 아닌 계정의 예
STUBS = r"""
# 시험 폴더의 위쪽 폴더에 이미 권한이 있는 계정은 믿는다. 시험은 Guests의 권한만 더해 본다.
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$TrustedSids = @($me) + $TrustedSids
for ($d = [IO.Path]::GetDirectoryName($TestDir); $d; $d = [IO.Path]::GetDirectoryName($d)) {
    $acl = [IO.Directory]::GetAccessControl($d)
    $sid = [Security.Principal.SecurityIdentifier]
    $TrustedSids += $acl.GetOwner($sid).Value
    $TrustedSids += $acl.GetAccessRules($true, $true, $sid) | ForEach-Object { $_.IdentityReference.Value }
}
function Write-Call([string]$Text) { [IO.File]::AppendAllText("$TestDir\calls.txt", "$Text`n") }
function Assert-Administrator {}
function Assert-PortalFolder {}
function Get-Service { param($Name) [pscustomobject]@{ Name = 'x'; StartType = $env:TEST_START_TYPE } }
function Start-Service { param($Name) Write-Call "start $Name" }
function Stop-Service { param($Name) Write-Call "stop $Name" }
function Set-Service { param($Name, $StartupType) Write-Call "set $Name $StartupType" }
function Get-CaddyConfig { @{ Origin = 'https://localhost'; Tls = 'internal' } }
function Wait-App { if ($env:TEST_APP_FAILS) { throw 'app' } }
function Wait-Https {}
function Invoke-Database([string]$Root, [string]$Program, [string[]]$Arguments, [string]$InputFile) {
    Write-Call "$Program $Arguments $InputFile"
    if ($Program -eq 'mariadb-dump') { Write-Text (Join-Path (Get-Location).ProviderPath 'db.sql') $env:TEST_DUMP }
    elseif ("$Arguments" -like '*information_schema*') { '1' }
    elseif ("$Arguments" -like '*FROM users*') { $env:TEST_USERS }
}
function Invoke-AppCli([string]$Root, [string[]]$Arguments) {
    Write-Call "cli $Arguments"
    if ($Arguments[0] -eq 'backup-files') { New-Item -ItemType Directory $Arguments[1] | Out-Null; [IO.File]::WriteAllText("$($Arguments[1]).sha256", '') }
    0
}
"""  # noqa: E501


class Portal:
    """설치된 포털과 백업 하나를 흉내 낸 폴더"""

    def __init__(self, directory: Path) -> None:
        self.directory = directory
        self.root = directory / "Portal"
        self.marker = self.root / "config" / "restore-unfinished"
        versions = self.root / "app" / "backend" / "migrations" / "versions"
        versions.mkdir(parents=True)
        (versions / "0012_settings.py").touch()
        (self.root / "app" / "version.txt").write_text("0.1.0 (abc)")
        (self.root / "config").mkdir()
        (self.root / "config" / "portal.env").write_text("DB_NAME=portal\n")
        (self.root / "config" / "app-port.txt").write_text("8000")
        (self.root / "data").mkdir()

        self.backup = directory / "portal-20270101-030000"
        (self.backup / "files").mkdir(parents=True)
        (self.backup / "files" / NAME).write_bytes(b"content")
        listing = f"{hashlib.sha256(b'content').hexdigest()}  {NAME}\n"
        (self.backup / "files.sha256").write_text(listing, newline="\n")
        (self.backup / "db.sql").write_text(DUMP, newline="\n")
        info = {
            "app": "0.1.0",
            "alembic": "0012",
            "db_sha256": hashlib.sha256(DUMP.encode()).hexdigest(),
            "files_sha256": hashlib.sha256(listing.encode()).hexdigest(),
        }
        (self.backup / "backup.json").write_text(json.dumps(info))

        self.scripts = directory / "scripts"
        shutil.copytree(SCRIPTS, self.scripts)
        for path in self.scripts.glob("*.ps1"):
            text = path.read_text("utf-8-sig").replace(INSTALL_DIR_RULE, ".")
            if path.name == "common.ps1":
                text += f"\n$TestDir = '{directory}'\n{STUBS}"
            path.write_text(text, "utf-8-sig")

    def run(self, script: str, *args: str, **env: str) -> tuple[int, str]:
        defaults = {"TEST_START_TYPE": "Automatic", "TEST_USERS": "0", "TEST_DUMP": DUMP}
        command = ["-File", str(self.scripts / script), *args, "-InstallDir", str(self.root)]
        return powershell(*command, env=defaults | env)

    def restore(self, *args: str, **env: str) -> tuple[int, str]:
        return self.run("restore.ps1", str(self.backup), *args, **env)

    @property
    def calls(self) -> str:
        path = self.directory / "calls.txt"
        return path.read_text("utf-8") if path.exists() else ""


def powershell(*args: str, env: dict[str, str] | None = None) -> tuple[int, str]:
    result = subprocess.run(
        ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", *args],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        env=os.environ | (env or {}),
        encoding="oem",
        errors="replace",
        timeout=60,
    )
    # 오류 문구는 창의 너비에서 줄이 나뉜다.
    return result.returncode, result.stdout.replace("\n", "")


@pytest.fixture
def portal(tmp_path: Path) -> Portal:
    return Portal(tmp_path)


def test_scripts_have_no_syntax_errors_and_a_bom() -> None:
    """BOM이 없으면 PowerShell 5.1이 한글을 다른 인코딩으로 읽는다."""
    paths = [*SCRIPTS.glob("*.ps1"), *SCRIPTS.parent.glob("*.ps1")]
    assert all(path.read_bytes().startswith(b"\xef\xbb\xbf") for path in paths)
    names = ",".join(f"'{path}'" for path in paths)
    code, output = powershell(
        "-Command",
        f"foreach ($p in {names}) {{ $e = $null; [void][Management.Automation.Language.Parser]"
        "::ParseFile($p, [ref]$null, [ref]$e); $e }",
    )
    assert (code, output) == (0, "")


# --- 복원 ---


def test_restore_into_an_empty_portal(portal: Portal) -> None:
    code, output = portal.restore()
    assert code == 0, output
    assert (portal.root / "data" / "files" / NAME).read_bytes() == b"content"
    assert not portal.marker.exists()
    order = ["stop PortalApp", "set PortalApp Disabled", "DROP DATABASE", "db.sql", "sessions"]
    order += ["cli verify-files", "set PortalApp Automatic", "start PortalApp"]
    positions = [portal.calls.index(item) for item in order]
    assert positions == sorted(positions)


def test_restore_names_a_missing_backup(portal: Portal) -> None:
    code, output = portal.run("restore.ps1", str(portal.directory / "none [1]"))
    assert code == 1
    assert "none [1]" in output


def test_restore_refuses_a_portal_in_use(portal: Portal) -> None:
    code, _ = portal.restore(TEST_USERS="1")
    assert code == 1
    (portal.root / "data" / "files").mkdir()
    (portal.root / "data" / "files" / NAME).touch()
    code, _ = portal.restore()
    assert code == 1
    assert "DROP" not in portal.calls
    assert "stop" not in portal.calls


def test_unfinished_restore_continues_only_if_the_app_never_ran(portal: Portal) -> None:
    portal.marker.touch()
    code, _ = portal.restore(TEST_USERS="1")  # 서비스를 다시 등록했거나 직접 켰다.
    assert code == 1
    assert "DROP" not in portal.calls
    code, output = portal.restore(TEST_USERS="1", TEST_START_TYPE="Disabled")
    assert code == 0, output
    assert not portal.marker.exists()


def test_failure_after_restore_does_not_ask_to_restore_again(portal: Portal) -> None:
    code, output = portal.restore(TEST_APP_FAILS="1")
    assert code == 1
    assert "update.ps1" in output
    assert not portal.marker.exists()


def test_changed_backup_is_refused_before_deleting_anything(portal: Portal) -> None:
    file = portal.backup / "files" / NAME
    file.write_bytes(b"CONTENT")
    code, output = portal.restore()
    assert code == 1
    assert NAME in output
    file.unlink()
    assert portal.restore()[0] == 1

    changed = DUMP.replace("0012", "0011")
    (portal.backup / "db.sql").write_text(changed, newline="\n")
    assert portal.restore("-IgnoreFileErrors")[0] == 1  # DB에는 예외가 없다.
    assert portal.calls == ""

    (portal.backup / "db.sql").write_text(DUMP, newline="\n")
    code, output = portal.restore("-IgnoreFileErrors")
    assert code == 0, output


@pytest.mark.parametrize("link", [True, False])
def test_backup_with_a_foreign_item_is_refused(portal: Portal, link: bool) -> None:
    outside = portal.directory / "outside"
    outside.mkdir()
    (outside / "secret.txt").touch()
    item = portal.backup / "files" / str(uuid.uuid4())
    if link:
        make_junction(item, outside)
    else:
        item.with_name("secret.txt").touch()
    assert portal.restore("-IgnoreFileErrors")[0] == 1
    assert portal.calls == ""


# --- 설치 ---


def test_install_refuses_an_unfinished_restore(portal: Portal) -> None:
    """앱을 켜면 덜 복원된 데이터가 쓰이고, 다음 복원이 그 뒤의 데이터를 지운다."""
    lock(portal, portal.root)
    (portal.root / ".portal").touch()
    portal.marker.touch()
    # 이미 있는 서비스로 보고 멈추지 않게 한다.
    common = portal.scripts / "common.ps1"
    common.write_text(common.read_text("utf-8-sig") + "\nfunction Get-Service {}\n", "utf-8-sig")
    code, output = portal.run("install.ps1", "-PublicOrigin", "https://portal.example.com")
    assert code == 1
    assert "restore.ps1" in output
    assert (portal.root / "app" / "version.txt").exists()


def test_update_refuses_an_unfinished_restore(portal: Portal) -> None:
    """서비스를 다시 켜 두면 restore.ps1이 이어서 하지 못한다."""
    portal.marker.touch()
    assert portal.run("update.ps1")[0] == 1
    assert portal.calls == ""


# --- 백업 폴더 ---


def lock(portal: Portal, folder: Path) -> None:
    """관리자가 만든 폴더처럼 상속을 끊는다."""
    script = f". '{portal.scripts / 'common.ps1'}'; $o = $TrustedSids | Select-Object -First 3"
    script += f"; icacls.exe '{folder}' /inheritance:r /grant ($o | % {{ \"*${{_}}:(OI)(CI)F\" }})"
    code, output = powershell("-Command", script + " | Out-Null; exit $LASTEXITCODE")
    assert code == 0, output


def make_junction(link: Path, target: Path) -> None:
    subprocess.run(["cmd", "/c", "mklink", "/J", link, target], check=True, capture_output=True)


def test_backup_creates_a_locked_folder(portal: Portal) -> None:
    parent = portal.directory / "backups"
    code, output = portal.run("backup.ps1", str(parent))
    assert code == 0, output
    # 같은 초에 두 번 실행하면 이름이 겹치므로 옮겨 둔다. 두 번째는 앞에서 만든 폴더를 쓴다.
    next(parent.iterdir()).rename(portal.directory / "first")
    code, output = portal.run("backup.ps1", str(parent))
    assert code == 0, output
    saved = next(parent.iterdir())
    assert re.fullmatch(r"portal-\d{8}-\d{6}", saved.name)
    info = json.loads((saved / "backup.json").read_text("utf-8"))
    digest = hashlib.sha256((saved / "db.sql").read_bytes()).hexdigest()
    assert (info["alembic"], info["db_sha256"].lower()) == ("0012", digest)


@pytest.mark.parametrize("where", ["parent", "ancestor", "junction", "drive"])
def test_backup_refuses_a_folder_others_can_change(portal: Portal, where: str) -> None:
    top = portal.directory / "top"
    parent = top / "backups"
    parent.mkdir(parents=True)
    lock(portal, top)
    if where == "junction":
        link = portal.directory / "link"
        make_junction(link, parent)
        parent = link
    elif where == "drive":
        parent = Path(portal.directory.anchor)
    else:
        folder = parent if where == "parent" else top
        # 위쪽 폴더의 권한이 상속되지 않아도 이름을 바꿀 수 있으면 안 된다.
        subprocess.run(["icacls", folder, "/grant", f"{GUESTS}:(M)"], check=True)
    code, _ = portal.run("backup.ps1", str(parent))
    assert code == 1
    assert portal.calls == ""


def test_backup_refuses_an_unfinished_restore(portal: Portal) -> None:
    portal.marker.touch()
    assert portal.run("backup.ps1", str(portal.directory / "backups"))[0] == 1
    assert portal.calls == ""


# --- README의 예약 작업 ---


def run_nightly(directory: Path, script: Path) -> int:
    """README의 명령에서 경로만 바꿔 작업 스케줄러와 같은 방식으로 실행한다."""
    match = re.search(r"\$command = @'\n(.+?)\n'@", README.read_text("utf-8"), re.DOTALL)
    assert match
    command = match[1].replace(r"C:\Portal\app\deploy\windows\backup.ps1", str(script))
    command = command.replace(r"D:\PortalBackup", str(directory))
    encoded = base64.b64encode(command.encode("utf-16-le")).decode()
    return powershell("-EncodedCommand", encoded)[0]


def test_nightly_command_deletes_old_backups_only_after_success(tmp_path: Path) -> None:
    script = tmp_path / "backup.ps1"
    directory = tmp_path / "backups"
    old = [f"portal-2026010{day}-030000" for day in range(1, 7)]
    for name in [*old, "portal-notes", "other"]:
        (directory / name).mkdir(parents=True)
    set_created(directory, datetime.now() - timedelta(days=30))

    def left() -> set[str]:
        return {path.name for path in directory.iterdir()}

    before = left()
    assert run_nightly(directory, script) != 0  # 포털을 제거해 스크립트가 없다.
    script.write_text("param($Path)\nthrow 'fail'\n")
    assert run_nightly(directory, script) != 0
    assert left() == before

    script.write_text('param($Path)\nNew-Item -ItemType Directory "$Path\\portal-20270101-030000"')
    assert run_nightly(directory, script) == 0
    # 모두 14일이 지났어도 최근 3개는 남는다.
    assert left() == {"portal-20270101-030000", *old[-2:], "portal-notes", "other"}


def set_created(directory: Path, when: datetime) -> None:
    command = f"Get-ChildItem '{directory}' | % {{ $_.CreationTime = '{when:%Y-%m-%d}' }}"
    assert powershell("-Command", command)[0] == 0


def test_caddy_sends_hsts() -> None:
    caddyfile = (SCRIPTS / "Caddyfile").read_text(encoding="utf-8")
    assert re.search(
        r'^\s*header Strict-Transport-Security "max-age=\{\$HSTS_MAX_AGE\}"\s*$', caddyfile, re.M
    )
