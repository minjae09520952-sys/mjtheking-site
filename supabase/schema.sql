-- PLUS_ALPHA 기록 동기화 표
-- Supabase 대시보드 → SQL Editor → New query 에 전체를 붙여넣고 Run.
-- 여러 번 실행해도 안전하다.

-- 1) 풀이 기록
create table if not exists public.pa_records (
  user_id    uuid        not null default auth.uid() references auth.users(id) on delete cascade,
  id         text        not null check (char_length(id) between 1 and 64),
  at         timestamptz not null,
  data       jsonb       not null check (pg_column_size(data) < 8192),
  created_at timestamptz not null default now(),
  primary key (user_id, id)
);
create index if not exists pa_records_user_created on public.pa_records (user_id, created_at);

-- 2) 끝낸 세션 요약
create table if not exists public.pa_sessions (
  user_id    uuid        not null default auth.uid() references auth.users(id) on delete cascade,
  id         text        not null check (char_length(id) between 1 and 64),
  at         timestamptz not null,
  data       jsonb       not null check (pg_column_size(data) < 8192),
  created_at timestamptz not null default now(),
  primary key (user_id, id)
);
create index if not exists pa_sessions_user_created on public.pa_sessions (user_id, created_at);

-- 3) 행 수준 보안: 로그인한 본인의 행만 읽기·추가·삭제. 수정은 없음(기록은 바뀌지 않는다).
alter table public.pa_records  enable row level security;
alter table public.pa_sessions enable row level security;

drop policy if exists "own records select" on public.pa_records;
drop policy if exists "own records insert" on public.pa_records;
drop policy if exists "own records delete" on public.pa_records;
create policy "own records select" on public.pa_records for select to authenticated using ((select auth.uid()) = user_id);
create policy "own records insert" on public.pa_records for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "own records delete" on public.pa_records for delete to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "own sessions select" on public.pa_sessions;
drop policy if exists "own sessions insert" on public.pa_sessions;
drop policy if exists "own sessions delete" on public.pa_sessions;
create policy "own sessions select" on public.pa_sessions for select to authenticated using ((select auth.uid()) = user_id);
create policy "own sessions insert" on public.pa_sessions for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "own sessions delete" on public.pa_sessions for delete to authenticated using ((select auth.uid()) = user_id);

-- 4) 권한: 로그인하지 않은 사용자(anon)는 접근 불가
revoke all on public.pa_records  from anon;
revoke all on public.pa_sessions from anon;
grant select, insert, delete on public.pa_records  to authenticated;
grant select, insert, delete on public.pa_sessions to authenticated;
