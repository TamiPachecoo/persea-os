-- Paused (Dez 2026): with the current Google permission (drive.meet.readonly)
-- Google refuses to export these transcripts ("The user has not granted the
-- app read access to the file"), so the job can't copy their text. Kept for
-- when the connection gets read access to them; re-enable with
--   select cron.schedule('meet-transcripts-sync', '*/15 * * * *', 'select private.call_meet_transcripts_sync()');
select cron.unschedule(jobid) from cron.job where jobname = 'meet-transcripts-sync';
update public.google_meet_drive_artifacts set transcript_attempts = 0, transcript_error = null where transcript_error is not null;
