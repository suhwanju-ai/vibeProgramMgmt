"""help_core가 이 프로젝트의 문서로 제대로 도는지 본다.

사용: python check_help_core.py <모두용 문서> [<제한 문서> ...]
"""

import sys
from pathlib import Path

from help_core import build_messages, load_documents, read_answer

documents = load_documents([Path(sys.argv[1])], [Path(p) for p in sys.argv[2:]])
total = sum(len(s.text) for s in documents.everyone + documents.privileged)
print(f"절: 모두 {len(documents.everyone)}, 제한 {len(documents.privileged)}, 글자 {total}")

limit = 3_000
public = {s.text for s in documents.everyone}
only_privileged = [s.standalone for s in documents.privileged if s.text not in public]
for query in ("사용 방법", *(s.title for s in documents.privileged[:20])):
    system, user = build_messages(documents.sections(privileged=False), query, [], limit)
    leaked = [t for t in only_privileged if t in system["content"]]
    assert not leaked, f"제한 문서가 일반 요청에 들어갔다: {query}"
    assert "질문-" in user["content"]
print("제한 문서 분리: 통과")

message = {"content": "<think>생각</think>답입니다."}
answer = read_answer({"message": message, "finish_reason": "stop"})
assert answer.text == "답입니다." and not answer.truncated
print("답 다듬기: 통과")
