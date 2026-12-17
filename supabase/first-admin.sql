-- NACH setup.sql im Supabase SQL Editor ausführen.
-- Ausgabe einmal privat kopieren. NICHT in GitHub, Chat oder öffentliche Dateien übernehmen.
-- Optional statt NULL die eigene E-Mail-Adresse in der INSERT-Abfrage setzen.
with secret as (
 select encode(extensions.gen_random_bytes(24),'hex') as code
), inserted as (
 insert into public.invites(code_hash,label,email,role,expires_at)
 select encode(extensions.digest(code,'sha256'),'hex'),'Erster Administrator',null,'admin',now()+interval '1 day'
 from secret where not exists(select 1 from public.profiles where role='admin')
 and not exists(select 1 from public.invites where role='admin' and claimed_at is null and revoked_at is null and expires_at>now())
 returning id
)
select secret.code as privater_admin_einladungscode from secret cross join inserted;
