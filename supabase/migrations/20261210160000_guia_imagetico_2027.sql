-- Guia Imagético — Persea 2027 (Dez 2026): a feminine and a masculine
-- version of the activity guide (was "Análise da Imagem Atual"). Each version
-- now says who it is for (audience); the current one per audience is shown —
-- client/activity-guide.js picks it by the student's choice (client_archetype_
-- settings.visual_set, the same as the Arquétipos results).
alter table public.activity_guide_versions
  add column if not exists audience text not null default 'female' check (audience in ('female', 'male'));

update public.activity_guide_versions set is_current = false where is_current;

with v_f as (
  insert into public.activity_guide_versions (version, pdf_url, published_at, is_current, audience)
  values (2, '../shared/assets/guia-imagetico-persea-2027-f.pdf', now(), true, 'female') returning id
), v_m as (
  insert into public.activity_guide_versions (version, pdf_url, published_at, is_current, audience)
  values (2, '../shared/assets/guia-imagetico-persea-2027-m.pdf', now(), true, 'male') returning id
)
insert into public.activity_guide_pages (guide_version_id, page_number, image_url) values
  ((select id from v_f), 1, '../shared/assets/guia-imagetico-2027-f/page-01.jpg'),
  ((select id from v_f), 2, '../shared/assets/guia-imagetico-2027-f/page-02.jpg'),
  ((select id from v_f), 3, '../shared/assets/guia-imagetico-2027-f/page-03.jpg'),
  ((select id from v_f), 4, '../shared/assets/guia-imagetico-2027-f/page-04.jpg'),
  ((select id from v_f), 5, '../shared/assets/guia-imagetico-2027-f/page-05.jpg'),
  ((select id from v_f), 6, '../shared/assets/guia-imagetico-2027-f/page-06.jpg'),
  ((select id from v_f), 7, '../shared/assets/guia-imagetico-2027-f/page-07.jpg'),
  ((select id from v_f), 8, '../shared/assets/guia-imagetico-2027-f/page-08.jpg'),
  ((select id from v_f), 9, '../shared/assets/guia-imagetico-2027-f/page-09.jpg'),
  ((select id from v_f), 10, '../shared/assets/guia-imagetico-2027-f/page-10.jpg'),
  ((select id from v_f), 11, '../shared/assets/guia-imagetico-2027-f/page-11.jpg'),
  ((select id from v_f), 12, '../shared/assets/guia-imagetico-2027-f/page-12.jpg'),
  ((select id from v_m), 1, '../shared/assets/guia-imagetico-2027-m/page-01.jpg'),
  ((select id from v_m), 2, '../shared/assets/guia-imagetico-2027-m/page-02.jpg'),
  ((select id from v_m), 3, '../shared/assets/guia-imagetico-2027-m/page-03.jpg'),
  ((select id from v_m), 4, '../shared/assets/guia-imagetico-2027-m/page-04.jpg'),
  ((select id from v_m), 5, '../shared/assets/guia-imagetico-2027-m/page-05.jpg'),
  ((select id from v_m), 6, '../shared/assets/guia-imagetico-2027-m/page-06.jpg'),
  ((select id from v_m), 7, '../shared/assets/guia-imagetico-2027-m/page-07.jpg');

update public.program_activities set title = 'Guia Imagético' where slug = 'activity-guide';
