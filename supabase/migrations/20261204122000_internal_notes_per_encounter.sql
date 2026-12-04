-- Notas internas organized per encounter (Dez 2026): note = "Geral";
-- encounter_notes = { "1": "...", "3": "..." }. Same admin-only table.
alter table public.client_internal_notes add column if not exists encounter_notes jsonb not null default '{}'::jsonb;
