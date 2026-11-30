# 향뜰리에 운영 대시보드

블로그 운영 현황을 한 화면에서 보는 정적 대시보드입니다. GitHub Pages로 서비스됩니다.

- 주간 발행 일정 (관리용 상태: 발행완료 / 임시저장 / 예정 / 미정)
- 11/12 이후 발행 글 목록과 글별 댓글 수 · 댓글 변동(NEW) 알람
- 이웃 답방 진행 현황 (누적 소통 · 제외 · 신규 발굴)
- 일별 방문자수 추이

## 구성

| 파일 | 역할 |
| --- | --- |
| `index.html` | 화면. `./data.json`을 fetch 해서 렌더링합니다. |
| `data.json` | 표시할 모든 수치와 목록. **이 파일만 고쳐 push하면 화면이 바로 갱신됩니다.** |

## 갱신 방법

1. `data.json`의 값을 최신으로 바꿉니다.
   - `meta.updated_label` — 갱신 시각
   - `comments.checked_label` / `comments.checked_at` — 댓글 확인 시각
   - `posts_since_1112[]` — 글별 `comments`(현재 댓글) / `prev_comments`(기록 기준) / `delta` / `has_new` / `reply_status` / `new_comment_note`
   - `comments.new_total`, `comments.new_posts`, `comments.alarms` — 요약과 알람 목록
2. `git add data.json && git commit -m "Update dashboard data" && git push`
3. 1~2분 뒤 페이지를 새로고침합니다.

`delta > 0`(또는 `has_new: true`)인 글이 있으면 상단 알람 카드와 표에 **NEW** 배지가 뜹니다.

## 프라이버시

이 저장소는 공개 저장소입니다. 실명, 연락처, 주소, 블로그 계정 ID, 이웃 블로그 아이디, 비공개 메모는 넣지 않습니다.
글 제목·발행일·댓글 수·통계 숫자처럼 이미 공개된 운영 정보만 담습니다.
검색엔진 노출을 막기 위해 `robots.txt`와 `noindex` 메타 태그를 두었습니다.
