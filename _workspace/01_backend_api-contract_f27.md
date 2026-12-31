# F27 초안에 사용법 더하기: API 계약 (#65)

모든 초안 객체에 `usage_guide: string | null`이 더해진다. 다른 요청, 응답, 오류, 권한은 그대로다. 마이그레이션 없음.

| 응답 | 위치 |
|---|---|
| `POST /api/imports/readme` | `draft.usage_guide` |
| `GET /api/imports/{id}` | `draft`가 null이 아니면 `draft.usage_guide` |

```json
{
  "name": "mytool", "type": "local", "summary": "사진을 날짜별로 정리합니다.",
  "description": "## 소개\n\n사진 정리 도구", "features": ["날짜별 폴더 만들기"],
  "tech_stack": ["Python"], "install_guide": "압축을 풀고 실행합니다.",
  "usage_guide": "1. 폴더를 고릅니다.\n2. **정리**를 누릅니다.",
  "tags": ["사진"], "version": null, "website_url": null
}
```

- Markdown, 10,000자 이하. 다듬는 규칙은 `install_guide`와 같다.
- `null`: 자료에서 찾지 못함, `partial`(ModelDock 실패·미설정), 이 항목이 생기기 전에 저장한 초안. 키는 항상 있다.
- `POST /api/programs`와 `PATCH /api/programs/{id}`의 `usage_guide`는 문자열만 받는다. 초안의 `null`을 그대로 보내면 422이므로 `install_guide`처럼 빈 문자열로 바꾸거나 빼고 보낸다.
- `usage_guide`는 모든 종류(website, local, app)에서 저장된다. `install_guide`는 local에서만 저장된다.
