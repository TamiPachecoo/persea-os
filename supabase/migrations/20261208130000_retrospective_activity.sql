-- Retrospectiva da jornada (Dez 2026): a positive-framed check-in Nay can add
-- to any encounter (Encontros → Personalizar → Atividades do app). It is a
-- "floating" activity: included in every program but in no phase, so it only
-- shows where Nay assigns it and never counts in phase progress.
insert into public.program_activities (slug, title, activity_type, display_order, description, route)
values ('retrospective', 'Retrospectiva da jornada', 'survey', 90,
        'Um olhar para tudo o que você já construiu até aqui: de onde partiu, o que já floresceu e o que vem pela frente.',
        'retrospectiva.html')
on conflict (slug) do update set title = excluded.title, description = excluded.description, route = excluded.route;

insert into public.program_activity_access (program_slug, activity_slug, access)
select p.slug, 'retrospective', 'included' from public.program_defs p
on conflict do nothing;

create table if not exists public.retrospectives (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  encounter_number int,
  answers jsonb not null default '{}'::jsonb,
  status text not null default 'in_progress' check (status in ('in_progress', 'submitted')),
  submitted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists retrospectives_client on public.retrospectives (client_id, created_at desc);
alter table public.retrospectives enable row level security;

-- The student reads and writes only her own.
create policy retrospectives_client_own on public.retrospectives for all
  using (exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.role = 'client' and p.client_id = retrospectives.client_id))
  with check (exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.role = 'client' and p.client_id = retrospectives.client_id));

-- The team reads all of them (Questionários tab).
create policy retrospectives_staff_read on public.retrospectives for select
  using (exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.role in ('admin', 'assistant')));
