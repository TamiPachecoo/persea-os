-- Profile photos must live on PERSEA's own storage (client-photos).
-- Real case (Dez 2026): 11 photos were Instagram CDN links; those are signed
-- and expire after a few days, so every one of them stopped loading and the
-- avatars hung/timed out across the app. The upload/import flow already
-- copies photos into client-photos; this clears the dead links (initials show
-- instead) and makes the database refuse any other kind of photo link.
update public.clients
   set photo_url = null
 where coalesce(photo_url, '') <> ''
   and photo_url not like 'https://bletlyuptkppacjcbcvw.supabase.co/storage/v1/object/public/client-photos/%';

alter table public.clients drop constraint if exists clients_photo_url_on_storage;
alter table public.clients add constraint clients_photo_url_on_storage check (
  photo_url is null or photo_url = ''
  or photo_url like 'https://bletlyuptkppacjcbcvw.supabase.co/storage/v1/object/public/client-photos/%'
);
