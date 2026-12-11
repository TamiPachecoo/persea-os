-- Pending financial items become tasks for the assistant (Dez 2026).
-- Every installment of an active payment plan that is overdue or due in the
-- next 3 days (not permuta, not demo students) gets one Tarefa
-- ('parcela:<line id>'), with the amount, method and due date. It closes by
-- itself once the installment is paid, and its title follows the state
-- (vence em… → em atraso). Runs hourly and right after a payment is recorded.
create or replace function private.sync_finance_tasks()
returns void language plpgsql security definer set search_path = '' as $$
declare r record; v_title text; v_notes text; v_key text;
begin
  for r in
    select l.id, l.amount_cents, l.due_date, l.method, l.label, c.client_id, cl.full_name,
           l.amount_cents - coalesce((select sum(a.amount_cents) from public.payment_allocations a
             join public.payments p on p.id = a.payment_id and p.status = 'paid' where a.payment_line_id = l.id), 0) as open_cents
    from public.contract_payment_lines l
    join public.payment_plan_versions v on v.id = l.payment_plan_version_id and v.status = 'active'
    join public.contracts c on c.id = l.contract_id
    join public.clients cl on cl.id = c.client_id
    where not coalesce(cl.is_demo, false) and coalesce(c.status, '') <> 'cancelled' and coalesce(l.method, '') <> 'permuta' and l.due_date is not null
  loop
    v_key := 'parcela:' || r.id;
    if r.open_cents <= 0 then
      perform private.complete_auto_task(v_key);
    elsif r.due_date <= (now() at time zone 'America/Sao_Paulo')::date + 3 then
      v_title := case when r.due_date < (now() at time zone 'America/Sao_Paulo')::date
          then 'Parcela em atraso · ' else 'Parcela vence ' || to_char(r.due_date, 'DD/MM') || ' · ' end
        || split_part(coalesce(r.full_name, 'aluna'), ' ', 1) || ' — R$ ' || translate(to_char(r.open_cents / 100.0, 'FM999G999G990D00'), ',.', '.,')
        || case when r.due_date < (now() at time zone 'America/Sao_Paulo')::date then ' (venceu ' || to_char(r.due_date, 'DD/MM') || ')' else '' end;
      v_notes := coalesce(r.label || E'\n', '') || 'Forma: ' || coalesce(r.method, 'a combinar') || E'\n'
        || 'Vencimento: ' || to_char(r.due_date, 'DD/MM/YYYY') || E'\n\n'
        || 'Confira com a aluna e, quando o pagamento entrar, marque a parcela como recebida no Financeiro dela. A tarefa fecha sozinha.';
      insert into public.team_tasks (auto_key, source, client_id, assigned_role, title, notes, due_at, created_by, created_by_name)
      values (v_key, 'auto', r.client_id, 'assistant', v_title, v_notes, (r.due_date::text || ' 12:00:00-03')::timestamptz, null, 'Sistema')
      on conflict (auto_key) do update set title = excluded.title, notes = excluded.notes
        where public.team_tasks.status <> 'done' and public.team_tasks.title is distinct from excluded.title;
    end if;
  end loop;
end $$;
revoke all on function private.sync_finance_tasks() from public, anon, authenticated;

create or replace function private.finance_tasks_after_payment()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform private.sync_finance_tasks();
  return null;
end $$;
drop trigger if exists trg_finance_tasks_alloc on public.payment_allocations;
create trigger trg_finance_tasks_alloc after insert or delete on public.payment_allocations
  for each statement execute function private.finance_tasks_after_payment();
drop trigger if exists trg_finance_tasks_payment on public.payments;
create trigger trg_finance_tasks_payment after update of status on public.payments
  for each statement execute function private.finance_tasks_after_payment();

select cron.unschedule(jobid) from cron.job where jobname = 'finance-tasks';
select cron.schedule('finance-tasks', '7 * * * *', 'select private.sync_finance_tasks()');
select private.sync_finance_tasks();
