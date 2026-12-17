# PLUS_ALPHA

EFFORT VISIBLE. 노력을 보이게.

개인용 P0 프로토타입입니다. 정적 사이트(HTML/CSS/JS)이고 GitHub Pages로 배포합니다. 풀이 기록·세션은 브라우저 IndexedDB(`plus_alpha` DB, `records`·`sessions` 저장소)에, 설정과 진행 중 세션은 localStorage에 저장합니다. localStorage는 용량(약 5MB)이 작아 기록이 1만 개를 넘으면 저장이 멈추므로 IndexedDB로 옮겼습니다(예전 기록은 처음 열 때 자동으로 옮김). 3만 개 기록에서 화면 전환 50ms 이하를 확인했습니다.

## 구조

```
index.html
css/style.css
js/app.js            학습 엔진 · 화면 (영단어/한자 공통)
js/data/english.js   ENG 세트 데이터
js/data/hanja.js     HNJ 세트 데이터
CNAME                mjtheking.site
assets/brand/        선택된 로고(04 VOLUME) SVG
tools/check-data.js  학습 데이터 검사기
```

## 구현된 것 (P0)

- HOME, PROBLEMS(ENGLISH / HANJA), 세트 목록, 검색(ID·제목·단어), 난이도·진행 상태 필터
- 모드: STUDY(기록 없음), RECALL(떠올린 뒤 자기 채점), TEST(4지선다, 끝난 뒤 채점)
- 정방향, 역방향, 혼합 출제. 무작위 또는 순서대로
- 미응답(건너뛰기)은 따로 기록. 중단한 뒤 이어 풀기 가능
- 결과 화면: +N, 정답률, 누적 기록, 기록 점 그리드, 다시 볼 문제
- 출제 설정(DIRECTION, ORDER)은 기기에 기억됨 (`pa.v1.prefs`, rememberOpts 기본 켜짐)
- 모바일 우선: 터치 기기에서 단축키 표시 숨김, RECALL 입력창 기본 숨김(키보드 안 뜸). "직접 입력하기"를 누르면 끌 때까지 유지(`recallTyping`), 키보드가 열리면 헤더를 접고 문제·입력·정답 확인을 보이는 영역 안에 모음, 주요 버튼 하단 배치
- 결과 화면의 "오답만 다시 풀기" (틀린 문제와 미응답만 다시 출제)
- TEST 오답 선택지는 같은 과목·같은 난이도의 모든 세트에서 뽑음
- 기록 보호: 저장 공간 유지 요청(navigator.storage.persist), 백업 후 50개 이상 쌓이면 알림
- RECORD: 누적 풀이, TODAY·7 DAYS, 종이 환산(A4 한 장 60문제 기준), 최근 26주 히트맵(칸을 누르면 그날 풀이 수), 세트 지도(NEW·IN PROGRESS·DONE), 단어를 누르면 이력(풀이·정답·평균 시간·최근 20회)
- RECORD 통계: ATTEMPTS / UNIQUE_WORDS / MASTERED(기준 미확정) 구분, 단어 벽, JSON 백업 내보내기·가져오기

## 집계 규칙 (임시)

| 항목 | 정의 |
|---|---|
| ATTEMPTS | 정답 또는 오답으로 판정된 제출 수 |
| SKIPPED | 미응답. ATTEMPTS에 포함하지 않음 |
| UNIQUE_WORDS | 한 번 이상 제출한 서로 다른 단어 수 |
| MASTERED_WORDS | 미확정 (P1) |
| SPEED | 세션 속도 점수 0~100. 정답 1개당 1.5초 이하 100점 → 10초 이상 0점(선형), 오답 0점. 합계 ÷ 제출 수(미응답 제외) |

모든 풀이 기록에는 출제 당시의 문제·정답·선택지, 세트 데이터 버전, 풀이 시간을 저장합니다.

## 데이터

현재 세트는 PLUS_ALPHA가 직접 작성했습니다. 영단어 12세트 120개(A 6, B 4, C 2), 한자 8세트 80자(A = 8급 50자 전체, B = 7급 일부)입니다. 급수와 난이도의 대응은 임시 기준입니다. 공식 데이터셋과 라이선스는 아직 정하지 않았습니다.
세트 형식은 `js/data/*.js`를 따르고, 내용을 고치면 `version`을 올립니다.

데이터를 추가하거나 고친 뒤에는 반드시 검사기를 돌립니다. 오류가 있으면 올리지 않습니다.

```
node tools/check-data.js
```

ID 형식·중복, 세트 크기(10~30), 한자 훈음 표기, 그리고 **역방향 문제에서 정답이 둘이 되는 경우**(한 단어의 대표 뜻이 다른 단어의 정답으로도 인정되는 경우)를 잡습니다.

## REVIEW (간격 반복)

단어마다 상자 0~5. 상자 = 다음 복습까지 간격(바로·1일·3일·7일·14일·30일).
오답·미응답 → 상자 0. 정답 → 복습할 때가 된 상태에서 맞혔을 때만 한 칸 위로(벼락치기 방지).
상태는 저장하지 않고 풀이 기록에서 매번 계산한다. 복습 기록은 `source: "REVIEW"`, `setId`는 단어가 속한 세트.
입구: 과목 목록 상단 배너(과목 전체), 세트 화면 REVIEW 칸(그 세트만). 한 번에 최대 20개.

## 미구현 (P1 이후)

CREATE, 숙달 판정, 자동 주관식 채점, 실물 기록 PDF, 계정·랭킹

## 배포 시 주의

브라우저가 예전 파일을 쓰지 않도록 `index.html`의 css·js 주소 뒤 `?v=` 값을 바꿀 때마다 올립니다 (예: `?v=20261216-2`).

## 로그인 (Supabase Auth)

- 설정: `js/config.js` (Project URL, publishable 키, 켜진 로그인 방법, 운영자 이메일). **secret / service_role 키는 절대 넣지 않는다.**
- supabase-js 2.120.1을 jsDelivr에서 SRI 고정으로 불러온다. 못 불러와도 사이트는 로그인 없이 그대로 동작한다.
- 구글 로그인은 Google 자체 버튼(GIS) → ID 토큰 → `signInWithIdToken`(nonce: Google엔 SHA-256 해시, Supabase엔 원본). 계정 선택 화면에 supabase.co 대신 mjtheking.site가 나온다. GIS를 못 불러오면 리디렉트 방식으로 대체.
- 지금 켜진 방법: 이메일 + 비밀번호 (Supabase에서 Confirm email 꺼 둠 — 메일 발송 서버(SMTP) 붙이기 전까지). 구글·카카오는 콘솔 설정 후 `providers`에서 켬.
- 화면: `#/login`(LOGIN), `#/register`(REGISTER). 로그인 후 상단은 ACCOUNT 하나.
- `requireConsent: true` → 가입 시 나이 확인(만 14세 미만은 보호자 동의 절차 준비 중 안내)·약관 동의. 동의 기록이 없는 계정은 로그인 후 확인 화면으로 보냄. 동의 기록은 사용자 메타데이터 `age_14plus`, `terms_agreed_at`, `terms_version`.
- 만 14세 미만: 보호자 동의(시행령 제17조의2 이메일 방식) 절차 준비 중. 그동안 로그인 없이 이용.
- Supabase 설정: Site URL `https://mjtheking.site`, Redirect URLs `https://mjtheking.site/**`.
- 개인정보처리방침·이용약관: `#/privacy`, `#/terms` (초안).

## 기록 동기화

- 서버 표: `supabase/schema.sql` (pa_records, pa_sessions). Supabase SQL Editor에서 한 번 실행. 행 수준 보안으로 본인 행만 읽기·추가·삭제, 수정 불가, anon 접근 불가.
- 기록은 바뀌지 않으므로 "안 올린 것 올리기(중복 무시) + 마지막으로 받은 뒤 새로 생긴 것 받기"로 합친다.
- 화면에는 지금 주인의 기록만 보인다: 로그인 중이면 그 계정 기록, 로그아웃 상태면 로그인 전 기록. 진행 중 세션도 주인별(`active2`).
- 로그인 전 기록을 계정에 저장하면 **옮겨진다**(로그인 전 화면에서는 사라짐). 새로 생긴 로그인 전 기록이 있으면 다음 로그인 때 다시 묻는다.
- 로그인 중 생긴 기록·세션에는 `uid`가 붙는다. 로그인 전 기록은 로그인 시 계정에 저장할지 묻고(계정 화면에서도 가능), 동의한 것만 올린다.
- 동기화 시점: 로그인 직후, 세션을 끝낼 때, 앱으로 돌아올 때, 온라인이 될 때, 계정 화면의 "지금 동기화".
- 이 SQL은 PGlite(Postgres)로 RLS 동작을 검증함: 남의 행 추가·조회·삭제 불가, 수정 불가, anon 불가, 탈퇴 시 기록 연쇄 삭제.
