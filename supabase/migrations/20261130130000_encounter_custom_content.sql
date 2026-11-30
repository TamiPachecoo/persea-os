alter table public.client_encounter_plans add column if not exists encounter_custom jsonb not null default '{}'::jsonb;
comment on column public.client_encounter_plans.encounter_custom is 'Per-student encounter content chosen by Nay, keyed by encounter number: {focus, homework[slug], bring[text], released[text]}. Missing key = standard program content. Student-visible.';
