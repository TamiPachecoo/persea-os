-- Assistants add combinados (notes, links, files) to every student meeting,
-- not only E3 / their own (Dez 2026). On a meeting that isn't theirs they
-- may change only the combinados fields — the guard below keeps date,
-- title, link, status etc. as they were.
create policy agenda_items_assistant_combinados on public.agenda_items for update
  using (private.is_staff_role('assistant') and related_student_id is not null)
  with check (private.is_staff_role('assistant') and related_student_id is not null);

create or replace function private.agenda_assistant_combinados_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_staff_role('assistant') then return new; end if;
  -- Her own meetings and assistant-led encounters (E3): full edit, as before.
  if old.assigned_to = 'assistant'
     or private.encounter_led_by_assistant((nullif(substring(old.title, '^\s*[Ee](\d+)'), ''))::int) then
    return new;
  end if;
  if (to_jsonb(new) - array['shared_notes', 'shared_links', 'shared_files', 'shared_updated_at', 'updated_at'])
     is distinct from (to_jsonb(old) - array['shared_notes', 'shared_links', 'shared_files', 'shared_updated_at', 'updated_at']) then
    raise exception 'A assistente só pode alterar os combinados deste encontro.';
  end if;
  return new;
end $$;
drop trigger if exists trg_agenda_assistant_combinados_guard on public.agenda_items;
create trigger trg_agenda_assistant_combinados_guard before update on public.agenda_items
  for each row execute function private.agenda_assistant_combinados_guard();
