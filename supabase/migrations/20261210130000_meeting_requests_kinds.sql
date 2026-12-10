-- Student meeting requests (Dez 2026): "Checkpoint rápido (30 min)" or
-- "Encontro mais longo" (she explains the situation; Nay analyses and
-- answers: adapt one of her encounters, or another suggestion).
alter table public.meeting_requests
  add column if not exists kind text not null default 'other' check (kind in ('checkpoint', 'encounter', 'other')),
  add column if not exists preferred_times text,
  add column if not exists resolution text,
  add column if not exists resolved_at timestamptz,
  add column if not exists resolved_by uuid references public.profiles(id) on delete set null;

-- Checkpoints in her contract (30 min each). null = not set yet; used ones
-- are her agenda_items of type 'checkpoint' (upcoming or completed).
alter table public.clients add column if not exists checkpoints_included int check (checkpoints_included is null or checkpoints_included between 0 and 50);

-- A student only creates a pending request, without the team's answer.
drop policy if exists meeting_requests_client_insert on public.meeting_requests;
create policy meeting_requests_client_insert on public.meeting_requests for insert
  with check (
    exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.role = 'client' and p.client_id = meeting_requests.client_id)
    and status = 'pending' and assigned_to is null and resolution is null and resolved_at is null and resolved_by is null
  );
