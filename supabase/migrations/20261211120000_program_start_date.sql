-- Program start date set by Nay (Dez 2026). null = as before (contract
-- signed/created date). Used for Início/Término on her page and in the app.
alter table public.clients add column if not exists program_start_date date;
