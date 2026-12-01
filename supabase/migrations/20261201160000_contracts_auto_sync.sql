-- Contrato assinado → convite de acesso automático (Dez 2026).
-- contracts-auto-sync roda a cada 10 min: busca assinaturas novas na
-- Autentique e envia o convite do app para quem assinou e ainda não tem
-- login. access_invite_handled_at marca o contrato como resolvido (uma vez
-- só). Contratos já assinados antes disto ficam marcados — ninguém antigo
-- recebe convite surpresa.
alter table public.contracts add column if not exists access_invite_handled_at timestamptz;
update public.contracts set access_invite_handled_at = now() where status = 'completed' and access_invite_handled_at is null;

do $$ begin
  if not exists (select 1 from vault.secrets where name = 'contracts_sync_token') then
    perform vault.create_secret(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'contracts_sync_token');
  end if;
end $$;

create or replace function public.contracts_sync_token()
returns text language sql stable security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'contracts_sync_token';
$$;
revoke all on function public.contracts_sync_token() from public, anon, authenticated;
grant execute on function public.contracts_sync_token() to service_role;

create or replace function private.call_contracts_auto_sync()
returns void language plpgsql security definer set search_path = '' as $$
declare tok text;
begin
  select decrypted_secret into tok from vault.decrypted_secrets where name = 'contracts_sync_token';
  if tok is null then return; end if;
  perform net.http_post(
    url := 'https://bletlyuptkppacjcbcvw.supabase.co/functions/v1/contracts-auto-sync',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-internal-token', tok),
    timeout_milliseconds := 60000
  );
end $$;
revoke all on function private.call_contracts_auto_sync() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'contracts-auto-sync';
select cron.schedule('contracts-auto-sync', '*/10 * * * *', 'select private.call_contracts_auto_sync()');
