# 향뜰리에 운영 대시보드

블로그 운영 현황을 한 화면에서 보는 정적 대시보드입니다. GitHub Pages로 서비스되며,
관리자로 로그인하면 Supabase에 붙어 글·일정을 직접 고칠 수 있습니다.

- 주간 발행 일정 (관리용 상태: 발행완료 / 임시저장 / 예정 / 글감 / 미정)
- 11/9 이후 발행 글 목록과 글별 댓글 수 · 댓글 변동(NEW) 알람
- 이웃 답방 진행 현황 (누적 소통 · 제외 · 신규 발굴)
- 일별 방문자수 추이
- AI 브리핑 인용수 (누적 · 월 누적 · 전월 기준선 + 최근 기록)
- **관리 모드**(로그인 시): 날짜별 글감 배정, 글감·초안 CRUD + AI 도우미, 백업·복원

## 구성

| 파일 | 역할 |
| --- | --- |
| `index.html` | 화면. 기존 대시보드 8개 섹션 + 관리 탭 3개(대시보드 · 글·일정 관리 · 백업·복원). |
| `app.js` | 렌더링과 관리 기능 전체(바닐라 JS, 빌드 없음). |
| `config.js` | `SUPABASE_URL` / `SUPABASE_ANON_KEY` 자리. 비워 두면 읽기 전용으로만 동작합니다. |
| `data.json` | 비로그인 화면에 표시할 수치·목록. **이 파일만 고쳐 push 해도 화면이 바로 갱신됩니다.** |
| `supabase/schema.sql` | DB 스키마(5개 테이블) + RLS + 본인 UID 고정. SQL Editor에 붙여 실행. |
| `supabase/functions/ai-blog-helper/` | AI 호출 Edge Function(서버 측 키 사용). |
| `../hyang-dashboard-tools/export_seed_sql.py` | 기존 `data.json` → 초기 적재용 `seed.sql` 생성기. |

## 두 가지 동작 모드

### 1) 읽기 전용 (기본값)

`config.js`가 비어 있거나 로그인하지 않았을 때입니다. `data.json`만 읽어서 기존과 똑같이 그립니다.
배치(`scheduled-actions/📊-블로그-대시보드-배치-갱신`)가 `data.json`을 갱신하면 화면도 따라 바뀝니다.

### 2) 관리 모드 (Supabase)

헤더의 작은 **관리 로그인** 버튼 → 이메일·비밀번호 로그인. 회원가입·비밀번호 찾기·관리자 페이지는 없습니다.
로그인하면 상단에 탭이 생기고, 데이터는 `data.json` 대신 Supabase에서 읽습니다.

- **대시보드** — 같은 화면. 일정의 날짜 행(또는 `+ 배정`)을 누르면 그 날짜에 글감을 고르거나
  새 제목을 바로 입력해 배정할 수 있습니다. 차트 아래에서 방문자수도 입력·수정합니다.
- **글·일정 관리** — 전체/글감/초안/예약/발행 필터, 새 글·일정 등록, 수정, 삭제,
  본문·해시태그·예약일 편집, AI 도우미(제목 추천 · 본문 다듬기 · 해시태그 · 댓글 답글).
- **백업·복원** — 5개 테이블 전체를 JSON 한 파일로 내려받고, JSON 업로드로 복원(확인 절차 있음).

## 관리 모드 준비 (한 번만)

1. Supabase 프로젝트 생성 → **SQL Editor** 에 `supabase/schema.sql` 전체 실행.
2. **Authentication → Providers → Email** 에서 *Enable sign ups* 끄기(Disable sign-ups).
3. **Authentication → Users → Add user** 로 본인 계정 1개 생성(Auto Confirm 켜기).
4. (권장) 프로젝트를 본인 계정에 고정 — SQL Editor 에서
   `insert into public.owner_lock (user_id) values ('<본인 UID>'::uuid);`
5. **Settings → API** 의 Project URL 과 `anon public` 키를 `config.js` 에 입력.
6. 기존 데이터를 옮기려면:
   ```
   python3 ../hyang-dashboard-tools/export_seed_sql.py --user-id <본인 UID>
   ```
   생성된 `supabase/seed.sql` 을 SQL Editor 에서 실행.
7. AI 도우미를 쓰려면:
   ```
   supabase functions deploy ai-blog-helper
   supabase secrets set OPENAI_API_KEY=sk-...
   ```

## 갱신 방법 (읽기 전용 화면)

1. `data.json`의 값을 최신으로 바꿉니다.
   - `meta.updated_label` — 갱신 시각
   - `comments.checked_label` / `comments.checked_at` — 댓글 확인 시각
   - `posts_since_1109[]` — 글별 `comments`(현재 댓글) / `prev_comments`(기록 기준) / `delta` / `has_new` / `reply_status` / `new_comment_note`
   - `comments.new_total`, `comments.new_posts`, `comments.alarms` — 요약과 알람 목록
   - `ai_briefing` — AI 브리핑 인용수. 매일 아침 전일 수치를 받으면 아래처럼 한 줄을 더합니다.
     ```json
     "ai_briefing": {
       "as_of": "2026-12-10",
       "total_citations": "1만",
       "dec_citations": "2.3천",
       "oct_baseline": 408,
       "total_visitors": 267033,
       "history": [ …, { "date": "2026-12-10", "month": "2.3천", "total": "1만" } ]
     }
     ```
     `history` 는 날짜 오름차순 스냅샷이고, 마지막 두 줄의 `month` 차이로 화면에 **전일 대비**(예: +0.4천)와
     최근 기록 칩이 자동으로 붙습니다. `month`/`total` 은 표시 문자열(`"2.1천"`, `"1만"`)만으로도 계산되지만,
     정확한 일일 증감을 보려면 `month_num`(예: `2100`)·`total_num` 을 함께 넣어도 됩니다.
2. `git add data.json && git commit -m "Update dashboard data" && git push`
3. 1~2분 뒤 페이지를 새로고침합니다.

`delta > 0`(또는 `has_new: true`)인 글이 있으면 상단 알람 카드와 표에 **NEW** 배지가 뜹니다.

## 프라이버시

이 저장소는 공개 저장소입니다.
`service_role` 키, AI API 키, 블로그 비밀번호, 이웃 블로그 아이디 같은 값은 절대 넣지 않습니다.
`config.js` 에는 공개되어도 안전한 Project URL 과 `anon` 키만 둡니다.
글 제목·발행일·댓글 수·통계 숫자처럼 이미 공개된 운영 정보만 담고,
검색엔진 노출을 막기 위해 `robots.txt`와 `noindex` 메타 태그를 두었습니다.

`seed.sql` 은 글 제목·댓글 수가 들어 있으므로 **커밋하지 마세요.**
