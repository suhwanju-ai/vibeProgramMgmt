# #30 저장소 변경 알림: 화면

- 기준: `02_ui-ux-reviewer_ux-spec_s6.md` 2장, 4장, 5.2의 #30 부분(D-27, D-32~D-36 권장안), `01_backend_api-contract_s6.md` 5장, 7장
- #26의 화면은 만들지 않았다. 메뉴 건수의 틀만 함께 쓰게 했다.

## 만든 것
| 화면 | 내용 | 파일 (`frontend/src/`) |
|---|---|---|
| 메뉴 | 항목마다 건수와 낭독 이름, `관리` 탭과 펼친 목록의 건수 | `components/menu-counts.ts`, `MemberNav`, `AppShell`, `features/checks/alerts.ts` |
| 내 프로그램 | `확인할 일` 요약, 카드 배지, `attention=repository_changed` 조건과 빈 목록 문구 | `features/checks/AlertSummary`, `ProgramCard`, `ProgramList`, `ProgramFilters`, `conditions.ts` |
| 상세 | `확인할 일`(넘기기 포함), `자동 확인` 패널 | `features/checks/`의 `ProgramTodos`, `ChecksPanel`, `DismissButton`, `repository-check.ts` |
| 다시 정리 | 달라진 항목이 없을 때 넘기기, README 안내 | `features/imports/Comparison` |
| 내 설정 | 토큰의 자동 확인 허용, 바뀐 문구 | `features/settings/BackgroundCheckChoice`, `GithubTokenPanel`, `GithubTokenForm` |

건수는 화면을 옮기거나 창에 돌아왔을 때와 넘기기, 다시 정리 적용, 프로그램 저장과 삭제 뒤에 다시 부른다.

## #26에서 이어 쓸 곳
- 메뉴: `down_sites`가 응답에 오면 숫자가 저절로 나온다. 없으면 0으로 본다. 회원과 관리자의 규칙은 `menuCounts`에 있고 시험도 있다.
- 조건: `conditions.ts`의 `Attention`, `attentionsOf`, `attentionNames`와 `ProgramList`의 `noAttention`에 값을 더한다.
- 요약: `AlertSummary`에 링크를 더한다. 프로그램 관리 화면에는 아직 두지 않았다.
- 상세: `ProgramTodos`에 접속 장애를, `ChecksPanel`에 `CheckRow`를 더한다. 둘 다 지금은 `repository_check`만 보고 그린다.
- 사내 주소를 허용하거나 취소한 뒤에는 `refreshAlerts`를 부른다.

## 스펙과 다르거나 스펙에 없어 정한 것
- **정리한 뒤에 알아차린 변경은 다시 정리 화면에서 넘기지 않는다.** `changed_at`이 작업의 `created_at`보다 늦으면 `이 정리를 시작한 뒤에 저장소가 또 바뀌었습니다. 다시 정리하면 새 변경까지 비교합니다.`를 보이고 버튼을 뺀다. 옛 작업의 주소를 다시 열면 비교하지 않은 커밋을 '달라진 것이 없다'며 넘기게 되기 때문이다. 넘기는 사이 또 바뀐 때도 같은 문구다. 상세에서는 그대로 넘길 수 있다.
- README 안내의 `프로그램 상세에서 넘길 수 있습니다.`는 소유자에게만 보인다. 다른 관리자는 넘길 수 없다.
- 토큰 삭제 확인의 `비공개 저장소의 변경도 확인할 수 없게 됩니다.`는 허용한 상태일 때만 보인다. 허용하지 않았으면 원래 확인하지 않는다.
- 토큰 허용의 답을 잃었는데 다시 확인하니 저장됐으면 오류를 지운다.

## 확인
| 명령 | 결과 |
|---|---|
| `tsc --noEmit` | 종료 코드 0 |
| `vitest run --maxWorkers=4` | 파일 34개, 시험 953개 통과 |
| `vite build` (임시 폴더로) | 성공. `frontend/dist`는 만들지 않았다 |

새 시험은 `repository-changes.test.tsx` 35개와 `conditions.test.ts` 1개다. 기존 시험은 새 필드에 맞춰 값만 더했다.

설치된 Chrome에서 임시 빌드를 가짜 API 응답으로 360px과 1280px에서 열어 봤다(내 프로그램, 상세, 내 설정, 프로그램 관리).

- 가로 넘침이 없다.
- 관리자 탭 5개가 360px에서 한 줄이다. `내 프로그램`, `의견함`, `관리`가 모두 `99+`여도 숫자가 옆 칸이나 글자를 가리지 않는다. `내 프로그램`과 `관리`가 각각 현재 탭일 때도 같다.
- 넘긴 뒤 초점이 알림에 있다.
- 응답 필드의 이름과 형식은 작업 중인 `backend/app/routers/me.py`, `programs.py`와 눈으로 대조했다.

## 확인하지 않은 것
- 실제 백엔드와의 연결, 화면 낭독기, 실제 휴대폰, 200% 확대
- e2e는 고치지도 실행하지도 않았다. 아래는 고쳐야 할 수 있다.
  - `program-detail.spec.ts:98` 부근: GitHub 주소가 있으면 고칠 수 있는 사람의 패널 순서에 `자동 확인`이 `이용 통계` 앞에 온다
  - 저장소가 바뀐 상세에는 `다시 정리` 링크가 둘이다(머리와 `확인할 일`)

## 계약에 관한 것
- 바꿀 것은 없다. 넘기기의 응답이 `null`일 수 있음(주소가 없을 때)은 계약에 없지만 백엔드 코드에 있어 화면도 처리한다.

## 리뷰 수정 (M-2, M-3)

위의 표와 수는 처음 구현 때의 기록이다. 지금 결과는 아래와 같다.

- **M-2:** `확인 전`의 문구를 `아직 확인하지 않았습니다. 하루에 한 번 확인합니다.`로 바꿨다. 새로 등록하면 하루 뒤에, 주소를 바꾸면 바로 확인하는데 응답으로는 가릴 수 없다. 한도에 걸리면 하루를 넘길 수도 있어 `하루 안에`라고 약속하지 않았다.
- **M-3:** 소유자가 아닌 관리자에게는 `GITHUB_TOKEN_INVALID`의 서버 문구 대신 `소유자가 등록한 GitHub 토큰을 쓸 수 없습니다. 소유자가 다시 등록해야 합니다.`를 보인다. 전에는 `자동 확인`에서 서버 문구 뒤에 설명만 덧붙였다. `확인할 일`과 `자동 확인`이 `features/checks/RepositoryProblem`을 함께 쓴다. 그래서 `확인할 일`에서도 소유자에게 `내 설정에서 토큰 확인` 링크가 보인다.
- UX 스펙 4.1과 4.2, `e2e/repository-changes.spec.ts`의 옛 문구 한 줄을 맞췄다.

| 명령 | 결과 |
|---|---|
| `tsc --noEmit` | 종료 코드 0 |
| `vitest run --maxWorkers=4` | 파일 34개, 시험 955개 통과(새 시험 2개) |

e2e는 실행하지 않았다.

## 리뷰 M-1에 따른 화면 (`TOKEN_URL_NOT_CONFIRMED`)

지금 결과는 이 절의 것이다. 문구와 자리는 팀 리드가 확정했고 UX 스펙 4.1과 4.2에 넣었다.

- 소유자에게만 서버의 이유 아래에 `지금 주소: {github_url}`, `다시 저장하면 이 주소를 확인할 때 내 GitHub 토큰을 씁니다.`와 보조 버튼 `주소 다시 저장`을 둔다. 다른 관리자에게는 이유만 보인다. 내 설정 링크는 두지 않는다.
- 자리는 `자동 확인`이다. `changed`이면 이유가 있는 `확인할 일`에만 둔다.
- 누르면 `PATCH`에 화면에 보인 `github_url`과 `updated_at`을 보낸다. 주소가 같으므로 중복 확인과 비공개 확인은 나오지 않는다(`services/programs.py`를 읽어 확인).

| 결과 | 표시 |
|---|---|
| `200` | `주소를 저장했습니다. 저장소를 곧 확인합니다. 결과는 이 화면을 다시 열면 보입니다.` 초점은 알림으로 |
| `409 EDIT_CONFLICT` | 상세를 다시 불러 새 주소를 보이고 `그사이 프로그램이 바뀌었습니다. 주소를 확인한 뒤 다시 눌러 주세요.` 저절로 다시 보내지 않는다. 할 일이 없어졌으면 `그사이 프로그램이 바뀌어 최신 내용을 불러왔습니다.` |
| `404` | 상세를 다시 부른다 |
| 그 외 | 버튼 아래에 오류. 다시 눌러도 안전하다 |

- `changed`이면 다시 저장한 응답에도 옛 `error_code`가 남는다. 다음 확인이 끝날 때까지(`checked_at`이 바뀔 때까지) 버튼을 숨긴다. 그 전에 화면을 새로 열면 버튼이 다시 보이지만 눌러도 해가 없다.
- 새 파일: `features/checks/url-confirmation.ts`, `UrlConfirmation.tsx`. `ChecksPanel`은 `memberId`를 받고, 고칠 수 있는 사람에게만 그린다.

| 명령 | 결과 |
|---|---|
| `tsc --noEmit` | 종료 코드 0 |
| `vitest run --maxWorkers=4` | 파일 34개, 시험 962개 통과(새 시험 7개) |

e2e, 실제 백엔드와의 연결, 360px 화면은 이 변경에서 확인하지 않았다.
