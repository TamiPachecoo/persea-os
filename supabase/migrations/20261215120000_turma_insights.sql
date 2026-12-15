-- Inteligência da turma (Dez 2026, preview for Nay — not in the menu yet).
-- turma-insights reads the Meet transcripts copied into PERSEA
-- (google_meet_drive_artifacts.transcript_text) plus the team's encounter
-- notes, asks Claude for an attention/needs/content/patterns analysis and
-- stores each run here. Only the team (admin, assistant) reads the runs; only the Edge Function
-- (service role) writes them.
create table if not exists public.turma_insights (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id),
  status text not null default 'running' check (status in ('running', 'done', 'error')),
  model text,
  sources jsonb,
  result jsonb,
  error text,
  finished_at timestamptz
);
alter table public.turma_insights enable row level security;
drop policy if exists turma_insights_admin_read on public.turma_insights;
create policy turma_insights_admin_read on public.turma_insights for select to authenticated
  using (exists (select 1 from public.profiles where id = (select auth.uid()) and role in ('admin', 'assistant')));
revoke insert, update, delete on public.turma_insights from anon, authenticated;

-- Transcript copy back on (paused 10 Dez). With the new Drive read
-- permission requested on the Google connection, it starts saving text as
-- soon as Nay reconnects Google on the Agenda; until then each run stops at
-- the first "not granted" without spending retries.
update public.google_meet_drive_artifacts set transcript_attempts = 0, transcript_error = null
  where artifact_type = 'transcript' and transcript_text is null;
select cron.unschedule(jobid) from cron.job where jobname = 'meet-transcripts-sync';
select cron.schedule('meet-transcripts-sync', '*/15 * * * *', 'select private.call_meet_transcripts_sync()');
