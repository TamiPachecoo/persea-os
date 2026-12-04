-- Gravações → "Desconsiderar": Nay sets aside Drive files that aren't
-- relevant (not a student's session). They leave the lists and pickers but
-- are kept, so "Voltar a considerar" brings them back. Discovery's upsert
-- never touches these columns, so a new search doesn't undo it.
alter table public.google_meet_drive_artifacts add column if not exists ignored_at timestamptz;
alter table public.google_meet_drive_artifacts add column if not exists ignored_by uuid references public.profiles(id) on delete set null;
