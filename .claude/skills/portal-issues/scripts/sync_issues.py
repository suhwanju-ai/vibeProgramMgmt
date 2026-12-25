"""catalog.json과 GitHub 이슈를 동기화한다. 기본은 미리보기(dry-run)다.

사용: uv run sync_issues.py [--apply] [--update]
  --apply   없는 라벨, 마일스톤, 이슈를 만든다
  --update  --apply와 함께 쓰면 기존 이슈의 관리 구역과 제목도 맞춘다
"""

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
CATALOG = Path(__file__).resolve().parents[1] / "references" / "catalog.json"
BEGIN = "<!-- portal-feature:{key} -->"
END = "<!-- /portal-feature -->"


def gh(*args: str, stdin: str | None = None) -> str:
    result = subprocess.run(
        ["gh", *args], input=stdin, capture_output=True, encoding="utf-8", check=False
    )
    if result.returncode != 0:
        sys.exit(f"gh {' '.join(args[:3])} 실패: {result.stderr.strip()}")
    return result.stdout


def check_coverage(items: list[dict]) -> None:
    """PRD의 요구 번호가 catalog에 빠짐없이 있는지 확인한다."""
    prd = (ROOT / "PRD.md").read_text(encoding="utf-8")
    required = set(re.findall(r"^\| ([UPGLDM]-\d+) \|", prd, re.M))
    covered = {r for item in items for r in item["reqs"]}
    if missing := required - covered:
        sys.exit(f"catalog에 없는 PRD 요구: {sorted(missing)}")
    if unknown := covered - required:
        sys.exit(f"PRD에 없는 요구 번호: {sorted(unknown)}")
    print(f"PRD 요구 {len(required)}개 모두 catalog에 있음")


def render(item: dict, numbers: dict[str, int]) -> str:
    lines = [BEGIN.format(key=item["key"])]
    if item["stage"] is None:
        lines.append("PRD 4장의 '다음 버전' 항목입니다. 첫 버전에서는 만들지 않습니다.")
    else:
        reqs = ", ".join(item["reqs"]) or "(TRD 작업)"
        lines += ["**요구 번호:** " + reqs, f"**설계:** TRD.md {item['trd']}"]
        deps = ", ".join(f"#{numbers[d]}" if d in numbers else d for d in item["deps"])
        lines.append("**선행 이슈:** " + (deps or "없음"))
        lines += ["", "### 완료 조건", *[f"- [ ] {d}" for d in item["done"]]]
    lines.append(END)
    return "\n".join(lines)


def merge(body: str, key: str, block: str) -> str:
    """관리 구역만 바꾼다. 구역 밖의 글과 체크한 항목은 그대로 둔다."""
    start = body.index(BEGIN.format(key=key))
    stop = body.index(END, start) + len(END)
    for done in re.findall(r"^- \[[xX]\] (.+?)\s*$", body[start:stop], re.M):
        block = block.replace(f"- [ ] {done}\n", f"- [x] {done}\n")
    return body[:start] + block + body[stop:]


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--update", action="store_true")
    args = parser.parse_args()

    catalog = json.loads(CATALOG.read_text(encoding="utf-8"))
    repo, items = catalog["repo"], catalog["items"]
    check_coverage(items)

    existing = json.loads(
        gh("issue", "list", "-R", repo, "--state", "all", "--limit", "500",
           "--json", "number,title,body,state")
    )
    found: dict[str, dict] = {}
    for issue in existing:
        if match := re.search(r"<!-- portal-feature:(\w+) -->", issue["body"]):
            found[match.group(1)] = issue
    numbers = {key: issue["number"] for key, issue in found.items()}

    if args.apply:
        for name, (color, description) in catalog["labels"].items():
            gh("label", "create", name, "-R", repo, "--color", color,
               "--description", description, "--force")
        titles = gh("api", f"repos/{repo}/milestones?state=all", "--jq", ".[].title").split("\n")
        for title in catalog["milestones"].values():
            if title not in titles:
                gh("api", f"repos/{repo}/milestones", "-f", f"title={title}")

    for item in items:
        key = item["key"]
        block = render(item, numbers)
        if key not in found:
            print(f"생성 {key} {item['title']}")
            if args.apply:
                labels = item["labels"] + ([] if item["stage"] is None else ["feature"])
                command = ["issue", "create", "-R", repo, "--title", item["title"],
                           "--body-file", "-", "--label", ",".join(labels)]
                if item["stage"] is not None:
                    command += ["--milestone", catalog["milestones"][str(item["stage"])]]
                url = gh(*command, stdin=block).strip()
                numbers[key] = int(url.rsplit("/", 1)[1])
                print(f"  -> {url}")
            continue
        issue = found[key]
        body = issue["body"].replace("\r\n", "\n")
        merged = merge(body, key, block)
        if merged == body and issue["title"] == item["title"]:
            continue
        print(f"변경 {key} #{issue['number']} {item['title']}")
        if args.apply and args.update:
            gh("issue", "edit", str(issue["number"]), "-R", repo,
               "--title", item["title"], "--body-file", "-", stdin=merged)

    for key in found.keys() - {item["key"] for item in items}:
        print(f"catalog에서 사라짐 {key} #{found[key]['number']} (자동으로 닫지 않음)")
    if not args.apply:
        print("미리보기입니다. 반영하려면 --apply를 붙이세요.")


if __name__ == "__main__":
    main()
