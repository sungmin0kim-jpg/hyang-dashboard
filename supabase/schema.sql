-- ============================================================================
-- 향뜰리에 운영 대시보드 · Supabase 스키마 (개인 전용 / 단일 사용자)
-- ============================================================================
--
-- 이 파일은 Supabase 대시보드의 SQL Editor 에 통째로 붙여 넣고 한 번 실행하면 됩니다.
-- 여러 번 실행해도 안전하도록(idempotent) 작성했습니다.
--
-- 실행 순서
--   1) Supabase 프로젝트를 만들고 SQL Editor 에서 이 파일을 실행합니다.
--   2) Authentication → Providers → Email 에서 "Enable sign ups" 을 끕니다(Disable sign-ups).
--      → 회원가입 경로가 아예 사라지고, 미리 만들어 둔 본인 계정만 로그인할 수 있습니다.
--   3) Authentication → Users → "Add user" 로 본인 이메일/비밀번호 계정 1개만 만듭니다.
--      (Auto Confirm User 를 켜야 메일 확인 없이 바로 로그인됩니다.)
--   4) (권장) 아래 "본인 UID 고정" 절차로 이 프로젝트를 본인 계정 하나에 잠급니다.
--   5) Settings → API 의 Project URL 과 anon public key 를 대시보드 config.js 에 넣습니다.
--      ⚠️ service_role 키는 절대 프론트엔드/깃허브에 넣지 마세요. anon 키만 씁니다.
--
-- 테이블 5종
--   blog_posts          글감(idea) → 초안(draft) → 예약(scheduled) → 발행(published)
--   neighbor_activities 이웃 답방 · 신규 발굴 · 제외 계정
--   visitor_stats       날짜별 방문자수
--   ai_generations      AI 도우미 호출 이력 (Edge Function 이 기록)
--   dashboard_settings  목표치·기준일 등 운영 설정
--
-- 설계 원칙
--   · 모든 테이블에 RLS 를 켜고, 모든 정책은 auth.uid() = user_id 입니다.
--   · user_id 는 기본값이 auth.uid() 라서 클라이언트가 남의 id 를 넣을 수 없습니다
--     (INSERT 정책의 WITH CHECK 가 다시 한 번 막습니다).
--   · 사진 업로드는 이번 범위에서 다루지 않습니다(Storage 버킷 없음).
-- ============================================================================

begin;

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- 0) 공통: updated_at 자동 갱신
-- ---------------------------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 0-1) (선택) 본인 UID 고정 장치
--   owner_lock 에 행이 하나라도 있으면 그 UID 외에는 어떤 정책도 통과하지 못합니다.
--   비어 있으면 "로그인한 본인 계정" 기준(auth.uid() = user_id)으로만 동작합니다.
--   계정을 만든 뒤 아래를 실행하면 프로젝트가 그 계정 하나에 잠깁니다.
--     insert into public.owner_lock (user_id) values ('<본인 UID>'::uuid)
--       on conflict (user_id) do nothing;
--   해제하려면: delete from public.owner_lock;
-- ---------------------------------------------------------------------------
create table if not exists public.owner_lock (
  user_id uuid primary key,
  locked_at timestamptz not null default now()
);
alter table public.owner_lock enable row level security;
-- 정책을 만들지 않습니다 → anon/authenticated 는 읽을 수 없고,
-- security definer 함수(아래)와 service_role 만 참조합니다.
revoke all on public.owner_lock from anon, authenticated;

create or replace function public.hyang_owner_ok()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select not exists (select 1 from public.owner_lock)
      or exists (select 1 from public.owner_lock where user_id = auth.uid());
$$;

grant execute on function public.hyang_owner_ok() to authenticated;

-- ---------------------------------------------------------------------------
-- 1) blog_posts — 글감·초안·예약·발행 글 통합 (일정 배정 포함)
-- ---------------------------------------------------------------------------
create table if not exists public.blog_posts (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title          text not null default '',
  region         text,
  category       text,
  status         text not null default 'idea'
                 check (status in ('idea', 'draft', 'scheduled', 'published')),
  scheduled_date date,
  published_at   timestamptz,
  content_md     text,
  hashtags       text[] not null default '{}',
  comment_count  integer not null default 0 check (comment_count >= 0),
  reply_baseline integer check (reply_baseline is null or reply_baseline >= 0),
  reply_status   text not null default '수집중'
                 check (reply_status in ('수집중', '답방완료', '답방제외')),
  naver_log_no   text,
  notes          text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create index if not exists blog_posts_user_status_idx on public.blog_posts (user_id, status);
create index if not exists blog_posts_user_sched_idx  on public.blog_posts (user_id, scheduled_date desc);
create index if not exists blog_posts_user_pub_idx    on public.blog_posts (user_id, published_at desc);

drop trigger if exists blog_posts_touch on public.blog_posts;
create trigger blog_posts_touch before update on public.blog_posts
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- 2) neighbor_activities — 이웃 답방·신규 발굴·제외 계정
-- ---------------------------------------------------------------------------
create table if not exists public.neighbor_activities (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null default auth.uid() references auth.users (id) on delete cascade,
  blogger_id         text,
  nickname           text not null default '',
  source_type        text not null default 'reply'
                     check (source_type in ('reply', 'discovery', 'excluded')),
  status             text not null default 'pending'
                     check (status in ('pending', 'done', 'skipped')),
  target_post_log_no text,
  note               text,
  visited_at         date,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create index if not exists neighbor_user_status_idx on public.neighbor_activities (user_id, status);
create index if not exists neighbor_user_source_idx on public.neighbor_activities (user_id, source_type);
create index if not exists neighbor_user_visited_idx on public.neighbor_activities (user_id, visited_at desc);

drop trigger if exists neighbor_activities_touch on public.neighbor_activities;
create trigger neighbor_activities_touch before update on public.neighbor_activities
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- 3) visitor_stats — 날짜별 방문자수 (사용자별 날짜 1건)
-- ---------------------------------------------------------------------------
create table if not exists public.visitor_stats (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  stat_date  date not null,
  count      integer not null default 0 check (count >= 0),
  note       text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, stat_date)
);

drop trigger if exists visitor_stats_touch on public.visitor_stats;
create trigger visitor_stats_touch before update on public.visitor_stats
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- 4) ai_generations — AI 도우미 호출 이력 (Edge Function 이 기록)
-- ---------------------------------------------------------------------------
create table if not exists public.ai_generations (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  post_id      uuid references public.blog_posts (id) on delete set null,
  task_type    text not null
               check (task_type in ('seo_titles', 'draft_polish', 'hashtags', 'comment_reply')),
  prompt_input jsonb not null default '{}'::jsonb,
  output_text  text,
  model        text,
  created_at   timestamptz not null default now()
);

create index if not exists ai_generations_user_idx on public.ai_generations (user_id, created_at desc);
create index if not exists ai_generations_post_idx on public.ai_generations (post_id);

-- ---------------------------------------------------------------------------
-- 5) dashboard_settings — 목표치·기준일 등 운영 설정 (사용자당 1행)
-- ---------------------------------------------------------------------------
create table if not exists public.dashboard_settings (
  user_id         uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  blog_name       text not null default '향뜰리에',
  subtitle        text not null default '블로그 운영 대시보드',
  posts_since     date not null default date '2026-11-09',
  discovery_total integer not null default 0,
  discovery_done  integer not null default 0,
  discovery_note  text,
  updated_at      timestamptz not null default now()
);

drop trigger if exists dashboard_settings_touch on public.dashboard_settings;
create trigger dashboard_settings_touch before update on public.dashboard_settings
  for each row execute function public.touch_updated_at();

-- ============================================================================
-- RLS — 모든 테이블 켜고, 소유자 본인만 SELECT/INSERT/UPDATE/DELETE
-- ============================================================================

alter table public.blog_posts          enable row level security;
alter table public.neighbor_activities enable row level security;
alter table public.visitor_stats       enable row level security;
alter table public.ai_generations      enable row level security;
alter table public.dashboard_settings  enable row level security;

-- anon(비로그인)은 아무 권한도 갖지 않습니다.
revoke all on public.blog_posts          from anon;
revoke all on public.neighbor_activities from anon;
revoke all on public.visitor_stats       from anon;
revoke all on public.ai_generations      from anon;
revoke all on public.dashboard_settings  from anon;

grant select, insert, update, delete on public.blog_posts          to authenticated;
grant select, insert, update, delete on public.neighbor_activities to authenticated;
grant select, insert, update, delete on public.visitor_stats       to authenticated;
grant select, insert, update, delete on public.ai_generations      to authenticated;
grant select, insert, update, delete on public.dashboard_settings  to authenticated;

-- ── blog_posts ──────────────────────────────────────────────────────────────
drop policy if exists blog_posts_select_own on public.blog_posts;
create policy blog_posts_select_own on public.blog_posts
  for select to authenticated
  using (public.hyang_owner_ok() and auth.uid() = user_id);

drop policy if exists blog_posts_insert_own on public.blog_posts;
create policy blog_posts_insert_own on public.blog_posts
  for insert to authenticated
  with check (public.hyang_owner_ok() and auth.uid() = user_id);

drop policy if exists blog_posts_update_own on public.blog_posts;
create policy blog_posts_update_own on public.blog_posts
  for update to authenticated
  using (public.hyang_owner_ok() and auth.uid() = user_id)
  with check (public.hyang_owner_ok() and auth.uid() = user_id);

drop policy if exists blog_posts_delete_own on public.blog_posts;
create policy blog_posts_delete_own on public.blog_posts
  for delete to authenticated
  using (public.hyang_owner_ok() and auth.uid() = user_id);

-- ── neighbor_activities ─────────────────────────────────────────────────────
drop policy if exists neighbor_select_own on public.neighbor_activities;
create policy neighbor_select_own on public.neighbor_activities
  for select to authenticated
  using (public.hyang_owner_ok() and auth.uid() = user_id);

drop policy if exists neighbor_insert_own on public.neighbor_activities;
create policy neighbor_insert_own on public.neighbor_activities
  for insert to authenticated
  with check (public.hyang_owner_ok() and auth.uid() = user_id);

drop policy if exists neighbor_update_own on public.neighbor_activities;
create policy neighbor_update_own on public.neighbor_activities
  for update to authenticated
  using (public.hyang_owner_ok() and auth.uid() = user_id)
  with check (public.hyang_owner_ok() and auth.uid() = user_id);

drop policy if exists neighbor_delete_own on public.neighbor_activities;
create policy neighbor_delete_own on public.neighbor_activities
  for delete to authenticated
  using (public.hyang_owner_ok() and auth.uid() = user_id);

-- ── visitor_stats ───────────────────────────────────────────────────────────
drop policy if exists visitor_select_own on public.visitor_stats;
create policy visitor_select_own on public.visitor_stats
  for select to authenticated
  using (public.hyang_owner_ok() and auth.uid() = user_id);

drop policy if exists visitor_insert_own on public.visitor_stats;
create policy visitor_insert_own on public.visitor_stats
  for insert to authenticated
  with check (public.hyang_owner_ok() and auth.uid() = user_id);

drop policy if exists visitor_update_own on public.visitor_stats;
create policy visitor_update_own on public.visitor_stats
  for update to authenticated
  using (public.hyang_owner_ok() and auth.uid() = user_id)
  with check (public.hyang_owner_ok() and auth.uid() = user_id);

drop policy if exists visitor_delete_own on public.visitor_stats;
create policy visitor_delete_own on public.visitor_stats
  for delete to authenticated
  using (public.hyang_owner_ok() and auth.uid() = user_id);

-- ── ai_generations ──────────────────────────────────────────────────────────
drop policy if exists ai_select_own on public.ai_generations;
create policy ai_select_own on public.ai_generations
  for select to authenticated
  using (public.hyang_owner_ok() and auth.uid() = user_id);

drop policy if exists ai_insert_own on public.ai_generations;
create policy ai_insert_own on public.ai_generations
  for insert to authenticated
  with check (public.hyang_owner_ok() and auth.uid() = user_id);

drop policy if exists ai_update_own on public.ai_generations;
create policy ai_update_own on public.ai_generations
  for update to authenticated
  using (public.hyang_owner_ok() and auth.uid() = user_id)
  with check (public.hyang_owner_ok() and auth.uid() = user_id);

drop policy if exists ai_delete_own on public.ai_generations;
create policy ai_delete_own on public.ai_generations
  for delete to authenticated
  using (public.hyang_owner_ok() and auth.uid() = user_id);

-- ── dashboard_settings ──────────────────────────────────────────────────────
drop policy if exists settings_select_own on public.dashboard_settings;
create policy settings_select_own on public.dashboard_settings
  for select to authenticated
  using (public.hyang_owner_ok() and auth.uid() = user_id);

drop policy if exists settings_insert_own on public.dashboard_settings;
create policy settings_insert_own on public.dashboard_settings
  for insert to authenticated
  with check (public.hyang_owner_ok() and auth.uid() = user_id);

drop policy if exists settings_update_own on public.dashboard_settings;
create policy settings_update_own on public.dashboard_settings
  for update to authenticated
  using (public.hyang_owner_ok() and auth.uid() = user_id)
  with check (public.hyang_owner_ok() and auth.uid() = user_id);

drop policy if exists settings_delete_own on public.dashboard_settings;
create policy settings_delete_own on public.dashboard_settings
  for delete to authenticated
  using (public.hyang_owner_ok() and auth.uid() = user_id);

commit;

-- ============================================================================
-- 본인 UID 확인 방법
--   select id, email from auth.users;   ← 여기서 나온 uuid 가 본인 UID 입니다.
--   (대시보드의 Authentication → Users 화면에서도 복사할 수 있습니다.)
--
-- 이 UID 는 work/hyang-dashboard-tools/export_seed_sql.py 로 기존 data.json 을
-- 초기 적재할 때도 인자로 씁니다:  python3 export_seed_sql.py --user-id <UID>
-- ============================================================================
