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

-- 5) 권한 정리: Supabase 기본 권한(ALL)을 걷어내고 필요한 것만 다시 준다
revoke all on public.pa_records  from authenticated, public;
revoke all on public.pa_sessions from authenticated, public;
grant select, insert, delete on public.pa_records  to authenticated;
grant select, insert, delete on public.pa_sessions to authenticated;

-- 6) 들어오는 값의 형식 (기존 행은 건드리지 않고 새로 들어오는 행부터 검사: not valid)
do $$
declare t text;
begin
  foreach t in array array['pa_records', 'pa_sessions'] loop
    execute format('alter table public.%I drop constraint if exists %I', t, t || '_id_format');
    execute format('alter table public.%I add constraint %I check (id ~ ''^[A-Za-z][A-Za-z0-9_-]{0,63}$'') not valid', t, t || '_id_format');
    execute format('alter table public.%I drop constraint if exists %I', t, t || '_data_object');
    execute format('alter table public.%I add constraint %I check (jsonb_typeof(data) = ''object'' and octet_length(data::text) < 2048) not valid', t, t || '_data_object');
    execute format('alter table public.%I drop constraint if exists %I', t, t || '_at_range');
    execute format('alter table public.%I add constraint %I check (at >= ''2024-01-01'' and at < ''2100-01-01'') not valid', t, t || '_at_range');
  end loop;
end $$;

-- 7) 남용 방지: 받은 시각은 서버가 정하고, 계정마다 총량과 시간당 양을 제한한다
--    기록: 총 50,000개, 한 시간에 5,000개 / 세션: 총 10,000개, 한 시간에 2,000개
--    (하루 60문제씩 2년 넘게 풀어도 남는 양. 한 행은 2KB 미만이라 계정 하나가 최대 약 120MB.
--     모자라면 숫자만 올려서 이 파일을 다시 실행. 넘으면 오류 메시지에 PA_LIMIT 가 붙는다)
create or replace function public.pa_stamp() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.created_at := now();
  return new;
end $$;

create or replace function public.pa_limit() returns trigger
language plpgsql set search_path = '' as $$
declare
  u uuid; total bigint; recent bigint;
  max_total bigint := case when tg_table_name = 'pa_records' then 50000 else 10000 end;
  max_hour  bigint := case when tg_table_name = 'pa_records' then 5000 else 2000 end;
begin
  for u in select distinct n.user_id from new_rows n loop
    -- 같은 계정의 동시 요청이 서로의 개수를 못 보고 한도를 같이 넘지 않도록 계정 단위로 줄 세운다
    perform pg_advisory_xact_lock(hashtextextended(tg_table_name || ':' || u::text, 0));
    if tg_table_name = 'pa_records' then
      select count(*) into total from public.pa_records where user_id = u;
      select count(*) into recent from public.pa_records where user_id = u and created_at > now() - interval '1 hour';
    else
      select count(*) into total from public.pa_sessions where user_id = u;
      select count(*) into recent from public.pa_sessions where user_id = u and created_at > now() - interval '1 hour';
    end if;
    if total > max_total then raise exception 'PA_LIMIT_TOTAL: 계정당 저장 한도를 넘었습니다'; end if;
    if recent > max_hour then raise exception 'PA_LIMIT_RATE: 한 시간에 올릴 수 있는 양을 넘었습니다'; end if;
  end loop;
  return null;
end $$;

revoke all on function public.pa_stamp() from public, anon, authenticated;
revoke all on function public.pa_limit() from public, anon, authenticated;

drop trigger if exists pa_records_stamp on public.pa_records;
drop trigger if exists pa_sessions_stamp on public.pa_sessions;
create trigger pa_records_stamp  before insert on public.pa_records  for each row execute function public.pa_stamp();
create trigger pa_sessions_stamp before insert on public.pa_sessions for each row execute function public.pa_stamp();

drop trigger if exists pa_records_limit on public.pa_records;
drop trigger if exists pa_sessions_limit on public.pa_sessions;
create trigger pa_records_limit  after insert on public.pa_records  referencing new table as new_rows for each statement execute function public.pa_limit();
create trigger pa_sessions_limit after insert on public.pa_sessions referencing new table as new_rows for each statement execute function public.pa_limit();

-- 8) 회원 탈퇴: 로그인한 본인 계정만 지운다. 기록·세션은 on delete cascade로 함께 지워진다.
--    (만 14세 미만이라 동의를 거절한 경우에도 이 함수로 방금 만든 계정을 바로 지운다)
create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  delete from auth.users where id = me;
end $$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
