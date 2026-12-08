-- Students' profile photos on PERSEA's own storage (Dez 2026). The saved
-- photo_url used to be an Instagram CDN link, which expires within days
-- and is blocked by phones when shown on another site. Public read so
-- <img> works everywhere (file names are random); only staff write.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('client-photos', 'client-photos', true, 5242880, array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/gif'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create policy client_photos_staff_write on storage.objects for insert to authenticated
  with check (bucket_id = 'client-photos' and exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.role in ('admin', 'assistant')));
create policy client_photos_staff_update on storage.objects for update to authenticated
  using (bucket_id = 'client-photos' and exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.role in ('admin', 'assistant')));
create policy client_photos_staff_delete on storage.objects for delete to authenticated
  using (bucket_id = 'client-photos' and exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.role in ('admin', 'assistant')));

-- One-time bulk import of the old links is started from the database
-- (client-photo-import with this internal token).
do $$ begin
  if not exists (select 1 from vault.secrets where name = 'photo_import_token') then
    perform vault.create_secret(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'photo_import_token');
  end if;
end $$;
create or replace function public.photo_import_token()
returns text language sql stable security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'photo_import_token';
$$;
revoke all on function public.photo_import_token() from public, anon, authenticated;
grant execute on function public.photo_import_token() to service_role;
