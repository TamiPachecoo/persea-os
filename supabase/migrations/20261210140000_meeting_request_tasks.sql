-- A student's meeting request becomes a task for Nay (Dez 2026): it shows in
-- Tarefas and, like every new task, sends a push to her phone (team-push).
-- Answering the request (status done) closes the task.
create or replace function private.meeting_request_task()
returns trigger language plpgsql security definer set search_path = '' as $$
declare who text;
begin
  if tg_op = 'INSERT' then
    select full_name into who from public.clients where id = new.client_id;
    insert into public.team_tasks (kind, title, notes, client_id, assigned_role, created_by, created_by_name, source, auto_key)
    values ('task',
      case new.kind when 'checkpoint' then 'Pedido de checkpoint (30 min)' when 'encounter' then 'Pedido de encontro mais longo' else 'Pedido de reunião' end
        || ' · ' || coalesce(who, 'aluna'),
      left(new.reason, 1500) || case when new.preferred_times is not null then E'\n\nMelhores horários: ' || new.preferred_times else '' end
        || E'\n\nResponda ou agende pela Agenda (Pedidos das alunas) ou na aba Encontros dela.',
      new.client_id, 'admin', null, 'App da aluna', 'auto', 'meeting_request:' || new.id);
  elsif new.status = 'done' and old.status is distinct from 'done' then
    update public.team_tasks set status = 'done', completed_at = now()
    where auto_key = 'meeting_request:' || new.id and status <> 'done';
  end if;
  return null;
end $$;
drop trigger if exists trg_meeting_request_task on public.meeting_requests;
create trigger trg_meeting_request_task after insert or update of status on public.meeting_requests
  for each row execute function private.meeting_request_task();
