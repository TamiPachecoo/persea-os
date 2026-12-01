-- Projeto de Imagem (image_guides: E3 materials + Ensaio Fotográfico): what
-- the assistant prepares does not need Nay's approval — she can deliver it
-- herself (Dez 2026). Kit Digital and Guia de Posicionamento keep the
-- admin-only rule (enforce_admin_only_delivery on those tables).
create or replace function public.enforce_staff_delivery()
returns trigger language plpgsql security definer set search_path = '' as $$
declare caller_role public.user_role;
begin
  if new.delivered_at is not distinct from old.delivered_at then return new; end if;
  select role into caller_role from public.profiles where id = auth.uid();
  if caller_role is null or caller_role not in ('admin', 'assistant') then
    raise exception 'Apenas a equipe pode aprovar e entregar este material.';
  end if;
  return new;
end $$;
drop trigger if exists trg_image_guides_admin_only_delivery on public.image_guides;
create trigger trg_image_guides_staff_delivery before update on public.image_guides
  for each row execute function public.enforce_staff_delivery();
