-- Mensagens → "Convite para a plataforma": the team sees whether the
-- student already created her password (and when she last logged in), to
-- send the right invite. Staff only; only yes/no + dates, never secrets.
create or replace function public.client_access_state(p_client_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when not exists (select 1 from public.profiles s where s.id = auth.uid() and s.role in ('admin', 'assistant')) then null
  else coalesce((
    select jsonb_build_object(
      'has_login', true,
      'has_password', coalesce(u.encrypted_password, '') <> '',
      'invited_at', u.invited_at,
      'last_sign_in_at', u.last_sign_in_at)
    from public.profiles p join auth.users u on u.id = p.id
    where p.client_id = p_client_id and p.role = 'client'
    order by u.last_sign_in_at desc nulls last limit 1
  ), jsonb_build_object('has_login', false, 'has_password', false)) end;
$$;
revoke all on function public.client_access_state(uuid) from public, anon;
grant execute on function public.client_access_state(uuid) to authenticated;
