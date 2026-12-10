-- Transcripts readable inside the app (Dez 2026). The Meet transcript Docs
-- live in Nay's Drive and asked students for access permission; their text
-- is now copied here by meet-transcripts-sync (every 15 min) and shown in
-- the student's Encontros page. Students already read their own matched
-- rows (google_meet_drive_artifacts_client_read), text included.
alter table public.google_meet_drive_artifacts
  add column if not exists transcript_text text,
  add column if not exists transcript_fetched_at timestamptz,
  add column if not exists transcript_error text,
  add column if not exists transcript_attempts int not null default 0;

do $$ begin
  if not exists (select 1 from vault.secrets where name = 'meet_transcripts_token') then
    perform vault.create_secret(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'meet_transcripts_token');
  end if;
end $$;

create or replace function public.meet_transcripts_token()
returns text language sql stable security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'meet_transcripts_token';
$$;
revoke all on function public.meet_transcripts_token() from public, anon, authenticated;
grant execute on function public.meet_transcripts_token() to service_role;

create or replace function private.call_meet_transcripts_sync()
returns void language plpgsql security definer set search_path = '' as $$
declare tok text;
begin
  select decrypted_secret into tok from vault.decrypted_secrets where name = 'meet_transcripts_token';
  if tok is null then return; end if;
  perform net.http_post(
    url := 'https://bletlyuptkppacjcbcvw.supabase.co/functions/v1/meet-transcripts-sync',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-internal-token', tok),
    timeout_milliseconds := 120000
  );
end $$;
revoke all on function private.call_meet_transcripts_sync() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'meet-transcripts-sync';
select cron.schedule('meet-transcripts-sync', '*/15 * * * *', 'select private.call_meet_transcripts_sync()');
