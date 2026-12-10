-- Encontros em dupla (Dez 2026). Students from the same company can go
-- through the same encounters together: one program, one set of encounters,
-- both in the room. clients.encounter_group_id links them (null = alone).
--
-- Each student keeps her own agenda_items row (so every per-student screen,
-- count and RLS rule keeps working), and the database keeps the rows of one
-- shared meeting identical:
--  - a new individual meeting for a linked student gets copies for her
--    partners (shared_meeting_id = the first row's id);
--  - date, status, link, Google event, combinados, confirmation… changed on
--    one row are copied to the others; deleting one deletes the others;
--  - their encounter plan (order, encounters included, names/content,
--    current encounter) is one plan, copied between them.
-- Image project items (e3_items) stay personal.

alter table public.clients add column if not exists encounter_group_id uuid;
create index if not exists clients_encounter_group on public.clients (encounter_group_id) where encounter_group_id is not null;
alter table public.agenda_items add column if not exists shared_meeting_id uuid;
create index if not exists agenda_items_shared_meeting on public.agenda_items (shared_meeting_id) where shared_meeting_id is not null;

create or replace function private.encounter_partners(p_client uuid)
returns setof uuid language sql stable security definer set search_path = '' as $$
  select c2.id from public.clients c1
  join public.clients c2 on c2.encounter_group_id = c1.encounter_group_id and c2.id <> c1.id
  where c1.id = p_client and c1.encounter_group_id is not null
$$;
revoke all on function private.encounter_partners(uuid) from public, anon, authenticated;

-- Meetings --------------------------------------------------------------
create or replace function private.agenda_shared_before_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.shared_meeting_id is null and new.type = 'individual_meeting' and new.related_student_id is not null
     and exists (select 1 from private.encounter_partners(new.related_student_id)) then
    new.shared_meeting_id := new.id;
  end if;
  return new;
end $$;

create or replace function private.agenda_shared_after_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.shared_meeting_id is not null and new.shared_meeting_id = new.id then
    insert into public.agenda_items (type, title, item_date, status, related_student_id, topic, prep_notes, general_notes,
      online_link, duration_minutes, assigned_to, assistant_persona, google_event_id, shared_notes, shared_links,
      shared_files, shared_updated_at, confirmation_status, confirmation_at, confirmation_by_name, shared_meeting_id)
    select new.type, new.title, new.item_date, new.status, p, new.topic, new.prep_notes, new.general_notes,
      new.online_link, new.duration_minutes, new.assigned_to, new.assistant_persona, new.google_event_id, new.shared_notes, new.shared_links,
      new.shared_files, new.shared_updated_at, new.confirmation_status, new.confirmation_at, new.confirmation_by_name, new.id
    from private.encounter_partners(new.related_student_id) p;
  end if;
  return null;
end $$;

create or replace function private.agenda_shared_after_update()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if pg_trigger_depth() > 1 or new.shared_meeting_id is null then return null; end if;
  update public.agenda_items s set
    title = new.title, item_date = new.item_date, status = new.status, topic = new.topic,
    online_link = new.online_link, duration_minutes = new.duration_minutes, assigned_to = new.assigned_to,
    assistant_persona = new.assistant_persona, google_event_id = new.google_event_id,
    shared_notes = new.shared_notes, shared_links = new.shared_links, shared_files = new.shared_files,
    shared_updated_at = new.shared_updated_at, confirmation_status = new.confirmation_status,
    confirmation_at = new.confirmation_at, confirmation_by_name = new.confirmation_by_name
  where s.shared_meeting_id = new.shared_meeting_id and s.id <> new.id;
  return null;
end $$;

create or replace function private.agenda_shared_after_delete()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if pg_trigger_depth() > 1 or old.shared_meeting_id is null then return null; end if;
  update public.encounter_requests set confirmed_agenda_item_id = null
  where confirmed_agenda_item_id in (select id from public.agenda_items where shared_meeting_id = old.shared_meeting_id and id <> old.id);
  delete from public.agenda_items where shared_meeting_id = old.shared_meeting_id and id <> old.id;
  return null;
end $$;

drop trigger if exists trg_agenda_shared_bi on public.agenda_items;
create trigger trg_agenda_shared_bi before insert on public.agenda_items for each row execute function private.agenda_shared_before_insert();
drop trigger if exists trg_agenda_shared_ai on public.agenda_items;
create trigger trg_agenda_shared_ai after insert on public.agenda_items for each row execute function private.agenda_shared_after_insert();
drop trigger if exists trg_agenda_shared_au on public.agenda_items;
create trigger trg_agenda_shared_au after update on public.agenda_items for each row execute function private.agenda_shared_after_update();
drop trigger if exists trg_agenda_shared_ad on public.agenda_items;
create trigger trg_agenda_shared_ad after delete on public.agenda_items for each row execute function private.agenda_shared_after_delete();

-- One plan --------------------------------------------------------------
create or replace function private.plan_shared_sync()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if pg_trigger_depth() > 1 then return null; end if;
  insert into public.client_encounter_plans (client_id, encounter_order, current_encounter, encounter_custom, included_encounters, updated_by, updated_at)
  select p, new.encounter_order, new.current_encounter, new.encounter_custom, new.included_encounters, new.updated_by, now()
  from private.encounter_partners(new.client_id) p
  on conflict (client_id) do update set
    encounter_order = excluded.encounter_order, current_encounter = excluded.current_encounter,
    encounter_custom = excluded.encounter_custom, included_encounters = excluded.included_encounters,
    updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  return null;
end $$;
drop trigger if exists trg_plan_shared_sync on public.client_encounter_plans;
create trigger trg_plan_shared_sync after insert or update on public.client_encounter_plans for each row execute function private.plan_shared_sync();

-- Linking (team only) -----------------------------------------------------
-- Links p_partner to p_client's encounters: same group, and p_client's plan
-- becomes the shared plan.
create or replace function public.link_encounter_partner(p_client uuid, p_partner uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare g uuid; gp uuid;
begin
  if not exists (select 1 from public.profiles where id = (select auth.uid()) and role in ('admin', 'assistant')) then
    raise exception 'apenas a equipe';
  end if;
  if p_client = p_partner then raise exception 'escolha outra aluna'; end if;
  select encounter_group_id into g from public.clients where id = p_client;
  select encounter_group_id into gp from public.clients where id = p_partner;
  g := coalesce(g, gp, gen_random_uuid());
  if gp is not null and gp <> g then update public.clients set encounter_group_id = g where encounter_group_id = gp; end if;
  update public.clients set encounter_group_id = g where id in (p_client, p_partner);
  insert into public.client_encounter_plans (client_id, updated_by, updated_at) values (p_client, (select auth.uid()), now())
  on conflict (client_id) do update set updated_at = now();
end $$;

create or replace function public.unlink_encounter_partner(p_client uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare g uuid;
begin
  if not exists (select 1 from public.profiles where id = (select auth.uid()) and role in ('admin', 'assistant')) then
    raise exception 'apenas a equipe';
  end if;
  select encounter_group_id into g from public.clients where id = p_client;
  update public.clients set encounter_group_id = null where id = p_client;
  if g is not null and (select count(*) from public.clients where encounter_group_id = g) < 2 then
    update public.clients set encounter_group_id = null where encounter_group_id = g;
  end if;
end $$;
revoke all on function public.link_encounter_partner(uuid, uuid) from public, anon;
revoke all on function public.unlink_encounter_partner(uuid) from public, anon;
grant execute on function public.link_encounter_partner(uuid, uuid) to authenticated;
grant execute on function public.unlink_encounter_partner(uuid) to authenticated;
