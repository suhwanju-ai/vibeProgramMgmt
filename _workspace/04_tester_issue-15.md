# 이슈 #15 시험: ModelDock 연동과 한도 설정

- 작성일: 2026-12-26, 브랜치 `feat/15-integrations`(커밋하지 않은 변경)
- 결론: **완료 조건 네 항목 모두 통과.** 결함은 Low 1건이다.
- 실제 ModelDock과 실제 키는 쓰지 않았다. 가짜 서버는 `127.0.0.1`의 HTTP 서버와 respx다.

## 완료 조건

| 완료 조건 | 판정 | 근거 |
|---|---|---|
| 주소, 키, 모델, 제한 시간 저장과 연결 시험 | 통과 | 화면(실제 백엔드와 가짜 ModelDock, 360px과 1280px): `admin-integrations.spec.ts` 첫 시험. API(MariaDB): `test_save_and_read`, `test_probe`, `test_probe_replies`, `test_longest_values`(새로 더함) |
| 다른 주소를 시험하거나 저장하려면 키를 다시 입력 | 통과 | 화면: 같은 E2E에서 `저장된 키 사용`이 막히고 가짜 서버의 요청 수가 늘지 않는다. API: `test_new_address_needs_the_key_again`, `test_concurrent_saves_never_mix_key_and_address` |
| http는 내부 주소에만 | 통과 | 화면: E2E에서 서버의 문구가 주소에 붙는다. API: `test_allowed_urls`, `test_rejected_urls`, `test_http_is_only_for_internal_hosts` |
| 자동 정리 횟수와 회원별 용량 변경 | 통과 | 화면: E2E 둘째 시험. API: `test_groups_are_saved_separately`, `test_quota_applies_to_the_next_upload`(새로 더함). 횟수는 저장까지만이고 적용은 #19다 |

## 결함

**[Low] 형식이 틀린 호스트 이름으로 연결 시험을 하면 `200`이 아니라 `500 INTERNAL_ERROR`다.**

- 재현: 관리자로 `POST /api/admin/integrations/modeldock/test`에 `{"base_url": "https://xn--a.invalid", "model": "m"}`을 보낸다. 마디가 64자인 `https://aaaa…(64자).invalid`도 같다. `http://xn--a`처럼 점이 없는 이름은 `http`에서도 같다.
- 기대: 계약 3.5는 연결에 실패해도 `200`이다. `422`로 거절하거나 `MODELDOCK_UNAVAILABLE`이어야 한다.
- 원인: `idna.IDNAError`(httpx)와 `UnicodeEncodeError`(DNS 조회)가 `complete`의 `except (httpx.HTTPError, httpx.InvalidURL)`에 걸리지 않는다. 저장할 때의 `HOST_NAME` 검사도 이런 이름을 받는다.
- 영향: 잘못 친 주소에서만 나고 비밀 값은 새지 않는다. 다만 이런 주소는 저장도 되며, #17과 #18이 `complete`를 그대로 쓰면 작업이 `ModelDockError`가 아닌 예외로 끝난다.
- respx는 실제 연결을 하지 않아 마디 길이 쪽은 모의 시험으로 드러나지 않는다. 고친 뒤 `outside.route().pass_through()`로 확인해야 한다.
- 고치지 않았고, 실패하는 시험도 저장소에 넣지 않았다.

## API와 화면의 경계

계약 3장, `routers/integrations.py`의 모델, `integrations.ts`의 타입을 함께 읽었다. 항목 이름, `null` 여부, `fields`의 이름, 숫자의 범위가 같다. 저장된 키를 쓰면 `api_key`를 보내지 않고, 지울 때만 `null`을 보낸다.

주소 비교는 화면이 서버보다 좁다. `/v1//v1/`나 줄이지 않은 IPv6처럼 서버에서는 같은 주소도 화면은 다르게 보고 키를 다시 묻는다. 키가 다른 곳으로 가는 방향은 아니므로 결함으로 보지 않았다.

## 더한 시험 (`test_integrations.py`)

| 시험 | 확인 | 일부러 망가뜨렸을 때 |
|---|---|---|
| `test_longest_values` | 2,048자 주소, 512자 키, 이모지 200자 모델이 MariaDB에 그대로 저장됨 | 확인하지 않음 |
| `test_quota_applies_to_the_next_upload` | API로 바꾼 한도가 다음 업로드를 막고(`413`) 연다(`201`). 있던 시험은 DB에 직접 넣은 한도만 봤다 | `quota_bytes`가 기본값만 주면 실패 |

## 망가뜨려 본 것 (저장소 밖의 복사본)

| 바꾼 것 | 실패한 시험 |
|---|---|
| 주소가 다를 때의 키 검사를 끔 | 8 |
| http의 내부 주소 검사를 끔 | 10 |
| ModelDock 저장의 잠금을 뺌 | 2 |
| 저장된 용량 한도를 무시 | 2 |
| 화면이 주소와 관계없이 저장된 키를 쓰게 함 | 7 (Vitest) |

임시 시험으로 관리자 6명이 두 묶음을 섞어 90번 저장했을 때도 모두 `200`이고, 응답마다 키와 주소가 짝이 맞았다.

## 실행한 명령

종료 코드는 명령마다 따로 받았다.

| 명령 | 종료 코드 | 결과 |
|---|---|---|
| `uv run --frozen pytest -q` (`backend/`, MariaDB) | 0 | 916 passed. 시험 2개를 더하기 전이다 |
| `uv run --frozen pytest -q tests/test_integrations.py` | 0 | 118 passed. 더한 뒤 |
| `uv run --frozen ruff check`, `ruff format --check`, `mypy` | 0 | 통과. 더한 뒤 |
| 복사본에서 `npx tsc --noEmit` | 0 | |
| 복사본에서 `npx vitest run` | 0 | 파일 20개, 시험 567개 통과 |
| 복사본에서 `npx vite build` 뒤 `E2E_PORT=8143 E2E_CHANNEL=chrome npx playwright test` | 0 | 107 passed |
| 복사본에서 임시 시험(호스트 이름, 실제 소켓, 동시 저장) | 1 | 7 failed, 19 passed. 실패 7개는 모두 위의 결함이다 |

E2E를 실행한 뒤 복사본의 `backend/app`, `backend/tests`, `frontend/src`, `frontend/e2e`가 임시 시험을 빼면 작업 폴더와 같은 것을 확인했다.

## 확인하지 못한 것

- 실제 ModelDock, 정상 인증서를 쓰는 `https` 연결의 성공(`https`는 respx 모의와 실패하는 연결만 봤다)
- 화면 낭독기, Firefox와 Safari
- 결함의 `500`이 화면에 어떻게 보이는지
