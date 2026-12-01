-- E3: "Direcionamento de Imagem" (preparado pela assistente) entra como
-- material do Projeto de Imagem. O check também passa a aceitar os itens
-- próprios da Nay (custom_…), que o app já oferecia.
alter table public.image_guides drop constraint if exists image_guides_slug_check;
alter table public.image_guides add constraint image_guides_slug_check check (
  slug = any (array['paleta_cores', 'estilo', 'moodboard_ensaio', 'guia_looks_mensal', 'guia_producoes_completo', 'ferramentas_nova_imagem', 'direcionamento_imagem'])
  or slug ~ '^custom_[a-z0-9_]{1,60}$'
);
insert into public.deliverable_catalog (kind, label, sort_order) values ('deliver', 'Direcionamento de Imagem', 15) on conflict do nothing;
