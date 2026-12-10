-- Encontros incluídos por aluna (Dez 2026). Nay chooses which encounters a
-- student has (e.g. Ascensão da Marca: 2 by contract, more if agreed).
-- null = the program standard (Persea: tier + skipped phases; Ascensão da
-- Marca: E1 and E2). Order stays in encounter_order, names/content in
-- encounter_custom.
alter table public.client_encounter_plans add column if not exists included_encounters int[];
