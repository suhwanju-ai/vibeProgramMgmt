"""Ubuntu 배포 스크립트 (TRD 12.1). 서비스를 설치하는 시험은 여기서 하지 않는다."""

import io
import re
import subprocess
import sys
from pathlib import Path

import pytest
from dotenv import dotenv_values

from tests.conftest import BACKEND_DIR

DEPLOY = BACKEND_DIR.parent / "deploy"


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
@pytest.mark.parametrize(
    "name", ["install", "update", "uninstall", "backup", "restore", "verify", "cli"]
)
def test_help_works_from_a_relative_path(name: str) -> None:
    """README는 저장소 폴더에서 상대 경로로 실행하게 한다."""
    script = f"deploy/ubuntu/{name}.sh"
    found = subprocess.run(
        ["bash", script, "--help"], cwd=DEPLOY.parent, capture_output=True, text=True, check=True
    )
    assert f"{script} " in found.stdout
    assert not found.stderr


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
