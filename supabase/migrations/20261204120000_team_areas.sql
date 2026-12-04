-- Each assistant has an area, shown wherever Nay picks who receives a task,
-- a question or a class (Dez 2026). Tami's profile name loses the
-- "Assistente (…)" wrapper: names are shortened by dropping parentheses,
-- which left her showing as just "Assistente".
alter table public.profiles add column if not exists team_area text;
update public.profiles set full_name = 'Tami Pacheco', team_area = 'Tecnologia e inovação'
 where id = 'b22e63e3-938f-46ce-8e0b-bab517e4b6ab';

drop function if exists public.team_members();
create function public.team_members()
returns table(id uuid, full_name text, role text, team_area text)
language sql stable security definer set search_path = '' as $$
  select p.id, nullif(btrim(regexp_replace(coalesce(p.full_name, ''), '\(.*?\)', '', 'g')), ''), p.role::text, p.team_area
  from public.profiles p
  where p.role in ('admin', 'assistant')
    and exists (select 1 from public.profiles me where me.id = (select auth.uid()) and me.role in ('admin', 'assistant'))
  order by p.role, p.full_name;
$$;
revoke all on function public.team_members() from public, anon;
grant execute on function public.team_members() to authenticated;
