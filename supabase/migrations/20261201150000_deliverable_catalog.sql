-- Lista de itens que a Nay escolhe por encontro, por aluna (Encontros →
-- Personalizar): kind 'deliver' = o que ela entrega; 'request' = o que
-- ela precisa receber da aluna. Itens novos criados ali entram aqui e
-- ficam disponíveis para todas as alunas. Só a equipe lê/escreve (o
-- texto escolhido é copiado para client_encounter_plans.encounter_custom).
create table if not exists public.deliverable_catalog (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('deliver', 'request')),
  label text not null check (length(trim(label)) between 1 and 200),
  sort_order int not null default 100,
  archived boolean not null default false,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index if not exists deliverable_catalog_kind_label on public.deliverable_catalog (kind, lower(trim(label)));
alter table public.deliverable_catalog enable row level security;
create policy deliverable_catalog_staff_all on public.deliverable_catalog for all
  using (private.is_staff_role('admin') or private.is_staff_role('assistant'))
  with check (private.is_staff_role('admin') or private.is_staff_role('assistant'));

insert into public.deliverable_catalog (kind, label, sort_order) values
  ('deliver', 'Guia de Posicionamento', 10),
  ('deliver', 'Cartela de Cores', 20),
  ('deliver', 'Guia de Produções', 30),
  ('deliver', 'Ferramentas para Nova Imagem', 40),
  ('deliver', 'Kit Digital', 50),
  ('deliver', 'Ensaio Fotográfico', 60),
  ('deliver', 'Direção de Marca', 70),
  ('deliver', 'Análise de Valor (devolutiva)', 80),
  ('deliver', 'Projeto de Posicionamento e Marca Pessoal', 90)
on conflict do nothing;
