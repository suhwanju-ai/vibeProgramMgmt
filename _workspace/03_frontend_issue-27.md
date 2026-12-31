# #27 버전별 변경 이력과 이전 파일 보관: 화면

- 기준: `02_ui-ux-reviewer_ux-spec_s6.md` 3장(D-28~D-31 권장안), `01_backend_api-contract_s6.md` 4장
- #26, #30의 화면은 만들지 않았다.

## 만든 것
| 화면 | 내용 | 파일 (`frontend/src/`) |
|---|---|---|
| 상세 | 패널 `변경 이력`: 목록, 더 보기, 고치기, 이전 파일 삭제 | `features/versions/`의 `VersionHistory`, `VersionEntry`, `VersionForm` |
| 상세 | `받기`의 이전 파일 안내, `프로그램 정보`의 `변경 이력` 링크, 삭제 확인의 문구 | `ProgramDownloads`, `ProgramInfo`, `DeleteProgramDialog` |
| `/programs/:id/versions/new` | 새 버전과 첫 기록, 지워질 파일 확인, 만든 뒤 올리기 | `pages/NewVersionPage`, `features/versions/NewVersionForm` |
| 수정 | 버전 도움말과 빈 이름 막기, 설치 파일과 용량 안내, 공개 범위 안내, 웹사이트로 바꾸기 막기 | `ProgramForm`, `program-form.ts`, `FileManager`, `UploadList` |
| 다시 정리 | `버전을 어떻게 바꿀까요?` | `features/imports/`의 `Comparison`, `CompareRow`, `compare.ts` |

- API 호출, 충돌과 잃은 응답의 확인, 받아 둔 이력의 갱신은 `features/versions/versions.ts`에 모았다.
- 변경 내용은 `SafeMarkdown`으로만 그린다. 제목을 h4부터 쓰도록 `topHeading`을 더했다.
- `FilePicker`, `UploadStep`은 새 버전 화면에서도 쓰도록 문구와 종류를 받게 했다. 떠날 때 묻는 창은 `FormLeaveDialog`로 뺐다.

## 스펙에 없어 정한 것
- 라우터는 한 번에 하나의 이탈 확인만 받는다. 상세에 의견 양식과 버전 양식이 함께 열릴 수 있어 확인을 `ProgramPage` 하나로 모았다. 둘 다 쓰던 중이면 의견의 창이 뜬다. 되살릴 입력은 양식마다 따로 남긴다.
- 첫 기록의 결과 문구는 `변경 내용을 기록했습니다.`다. 새 버전이라고 하지 않는다. 첫 기록이면 지워질 파일의 안내와 확인도 없다.
- 다시 정리에서 버전만 새 버전으로 기록하면 알림은 `이어서 새 버전을 만들어 주세요.`다.
- 만든 뒤 파일을 올리다 로그인이 끝나면, 돌아왔을 때 수정 화면으로 보낸다. 새 버전 화면을 다시 열면 두 번 만들 수 있기 때문이다.
- 아직 받지 않은 쪽의 버전을 고치다 로그인이 끝났으면, 되살린 버전을 목록 맨 뒤에 보인다.
- `next_removed_version.version`이 `null`이면 `이름 없는 버전`으로 보인다.

## 확인
| 명령 | 결과 |
|---|---|
| `tsc --noEmit` | 종료 코드 0 |
| `vitest run` | 파일 33개, 시험 913개 통과 |
| `vite build` (임시 폴더로) | 성공. `frontend/dist`는 만들지 않았다 |

새 시험은 `versions-page.test.tsx` 43개와 `SafeMarkdown` 1개다. 문구, 패널 순서, `QUOTA_EXCEEDED`의 표시가 바뀐 기존 시험은 맞춰 고쳤다.

설치된 Chrome에서 임시 빌드를 가짜 API 응답으로 360px과 1280px에서 열어 봤다.

- 상세, 고치기 양식, 새 버전, 수정 화면에 가로 넘침이 없다(긴 파일 이름, 50자 버전, 띄어쓰기 없는 300자).
- 파일 삭제 창, 더 보기, 고치기, 이탈 확인, 지우기 확인을 여닫은 뒤의 초점이 스펙대로다.
- 응답 필드는 `backend/app/routers/versions.py`, `programs.py`의 모양과 눈으로 대조했다.

## 확인하지 않은 것
- 실제 백엔드와의 연결, 화면 낭독기, 실제 휴대폰, 200% 확대
- e2e는 고치지도 실행하지도 않았다. 코드를 읽어 보면 아래는 고쳐야 할 수 있다.
  - `program-detail.spec.ts:98`: 고칠 수 있는 사람의 패널 순서에 `변경 이력`이 더해진다
  - `program-detail-check.spec.ts:102`: 버전 기록이 있으면 `버전` 줄에 `변경 이력` 링크가 있다
  - `reimport-check.spec.ts:341, 568`, `reimport.spec.ts:149`: 버전을 고르면 `이름만 고치기`나 `새 버전으로 기록`도 골라야 한다

## 계약에 관한 것
- 막히는 문제는 없었다.
- 계약의 상세 응답 설명에 `next_removed_version.version`이 `null`일 수 있는지 적혀 있지 않다. 화면은 두 경우를 모두 처리한다.
- '첫 기록'인지는 화면이 대소문자만 무시하고 미리 판단한다(스펙 3.3). 서버는 DB의 정렬 규칙으로 비교해 전각과 반각도 같다고 본다. 전각으로 적으면 화면은 새 버전이라고 안내하지만 서버는 첫 기록으로 처리한다. 이때 파일은 지워지지 않고, 만든 뒤의 문구는 응답의 `version_count`를 보고 첫 기록으로 알린다.

## 리뷰 결함 수정 (M-1)

위의 표와 '확인하지 않은 것'은 처음 구현 때의 기록이다. 지금 결과는 아래와 같다.

- **문제:** 새 버전 화면을 연 사이 지금 버전의 이름만 보낼 이름으로 고쳐지고 변경 내용도 같으면, `409`를 '이미 만들어짐'으로 보고 새 파일을 옛 버전에 올렸다. 답을 잃었을 때도 같았다.
- **고침:** `features/versions/versions.ts`의 `findReleased`가 `version_count`가 늘었는지도 본다. 이름만 고치면 늘지 않는다. 첫 기록은 0에서 1로 늘고, 버전 기록은 지울 수 없으므로 수가 줄지 않는다. 이 조건으로 필요 없어진 `existed` 확인은 뺐다.
- **스펙:** UX 스펙 3.3의 결과 표에 같은 조건을 넣었다.
- **시험:** `versions-page.test.tsx`에 4개를 더했다. 이름만 고쳐진 경우 2개(충돌, 답을 잃음)는 고치기 전에 실패했다. 첫 기록이 이미 남은 경우 2개는 고치기 전에도 뒤에도 통과한다.

| 명령 | 결과 |
|---|---|
| `tsc --noEmit` | 종료 코드 0 |
| `vitest run` | 파일 33개, 시험 917개 통과 |
| `vite build` | 성공 (`frontend/dist`에 만들었다) |
| `E2E_CHANNEL=chrome playwright test e2e/versions.spec.ts` | 21개 통과(준비 1개, 시험 10개 × 360px과 1280px). 실제 백엔드와 3399의 DB를 쓴다 |

M-1을 실제 서버로 재현하는 e2e는 없다. 다른 e2e 파일은 이번에 실행하지 않았다.
