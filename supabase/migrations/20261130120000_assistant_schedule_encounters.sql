-- The assistant can schedule a student's encounter (E1–E8) from the
-- student's journey on her page — an individual meeting titled "E<n> — …"
-- for a student. Nothing else on Nay's agenda; editing stays as before.
drop policy if exists agenda_items_assistant_schedule_encounter on public.agenda_items;
create policy agenda_items_assistant_schedule_encounter on public.agenda_items
  for insert to authenticated
  with check (
    private.is_staff_role('assistant')
    and type = 'individual_meeting'
    and related_student_id is not null
    and title ~ '^\s*E\d+'
    and coalesce(assigned_to, 'nay') in ('nay', 'assistant')
  );
