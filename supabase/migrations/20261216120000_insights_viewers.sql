-- Inteligência da turma goes live (Dez 2026), visible only to the people on
-- this list — for now Nay and Tami. Not by role: Nathália (assistant) does
-- not see it. Nobody can add themselves (no write policy; only the service
-- role/migrations change the list).
create table if not exists public.insights_viewers (
  user_id uuid primary key references auth.users(id) on delete cascade,
  added_at timestamptz not null default now()
);
alter table public.insights_viewers enable row level security;
revoke all on public.insights_viewers from anon, authenticated;

insert into public.insights_viewers (user_id)
select id from public.profiles where id in ('3df7be87-aae5-4d09-a7b6-037645eb4a09', 'b22e63e3-938f-46ce-8e0b-bab517e4b6ab')
on conflict do nothing;

create or replace function public.can_view_insights()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.insights_viewers where user_id = (select auth.uid()));
$$;
revoke all on function public.can_view_insights() from public, anon;
grant execute on function public.can_view_insights() to authenticated;

-- Each analysis covers a period (null = everything).
alter table public.turma_insights add column if not exists period_from date;
alter table public.turma_insights add column if not exists period_to date;

drop policy if exists turma_insights_admin_read on public.turma_insights;
drop policy if exists turma_insights_viewers_read on public.turma_insights;
create policy turma_insights_viewers_read on public.turma_insights for select to authenticated
  using ((select public.can_view_insights()));
