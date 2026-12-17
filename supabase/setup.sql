-- In einem neuen Supabase-Projekt als SQL-Editor/Projektinhaber einmal ausführen.
-- Öffentliche Web-App, private Daten hinter Auth + RLS. Keine Service-Keys im Frontend.
begin;
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create table public.profiles (
 id uuid primary key references auth.users(id) on delete cascade,
 display_name text not null check(length(display_name) between 1 and 80),
 avatar_key text,
 role text not null default 'member' check(role in ('admin','member')),
 active boolean not null default true,
 created_at timestamptz not null default now()
);
create table public.invites (
 id uuid primary key default gen_random_uuid(),
 code_hash text not null unique,
 label text not null default '',
 email text,
 role text not null default 'member' check(role in ('admin','member')),
 created_by uuid references public.profiles(id) on delete set null,
 created_at timestamptz not null default now(),
 expires_at timestamptz not null,
 claimed_by uuid,
 claimed_at timestamptz,
 revoked_at timestamptz
);
create table public.restaurants (
 id uuid primary key,
 creator_id uuid not null references public.profiles(id) on delete restrict,
 data jsonb not null,
 updated_at timestamptz not null default now()
);
create table public.reviews (
 restaurant_id uuid not null references public.restaurants(id) on delete cascade,
 user_id uuid not null references public.profiles(id) on delete cascade,
 data jsonb not null,
 updated_at timestamptz not null default now(),
 primary key(restaurant_id,user_id)
);
create table public.favorites (
 restaurant_id uuid not null references public.restaurants(id) on delete cascade,
 user_id uuid not null references public.profiles(id) on delete cascade,
 primary key(restaurant_id,user_id)
);

create function public.is_active_member() returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.profiles p join auth.users u on u.id=p.id where p.id=auth.uid() and p.active and u.email_confirmed_at is not null);
$$;
create function public.is_admin() returns boolean language sql stable security definer set search_path='' as $$
 select public.is_active_member() and exists(select 1 from public.profiles where id=auth.uid() and role='admin');
$$;
create function public.require_member() returns void language plpgsql stable security definer set search_path='' as $$
begin
 if not public.is_active_member() then raise exception 'Kein aktives Mitglied.' using errcode='42501';end if;
end;$$;

-- Einladungen werden serverseitig eingelöst. Nutzer dürfen Role/Status nicht über Auth-Metadaten setzen.
create function public.handle_invited_signup() returns trigger language plpgsql security definer set search_path='' as $$
declare inv public.invites%rowtype; code text; nickname text;
begin
 code:=lower(trim(coalesce(new.raw_user_meta_data->>'invite_code','')));
 nickname:=left(trim(coalesce(new.raw_user_meta_data->>'display_name','')),80);
 if code !~ '^[0-9a-f]{48}$' or length(nickname)<1 then raise exception 'Invitation required';end if;
 select * into inv from public.invites
 where code_hash=encode(extensions.digest(code,'sha256'),'hex')
  and claimed_at is null and revoked_at is null and expires_at>now()
  and (email is null or lower(email)=lower(new.email))
 for update;
 if not found then raise exception 'Invalid invitation';end if;
 insert into public.profiles(id,display_name,role) values(new.id,nickname,inv.role);
 update public.invites set claimed_by=new.id,claimed_at=now() where id=inv.id;
 return new;
end;$$;
create trigger popps_invited_signup after insert on auth.users for each row execute function public.handle_invited_signup();

alter table public.profiles enable row level security;
alter table public.invites enable row level security;
alter table public.restaurants enable row level security;
alter table public.reviews enable row level security;
alter table public.favorites enable row level security;

-- Die Browser-Rolle darf nur lesen. Ausschließlich kontrollierte RPCs schreiben.
revoke all on public.profiles,public.invites,public.restaurants,public.reviews,public.favorites from public,anon,authenticated;
grant select on public.profiles,public.restaurants,public.reviews,public.favorites to authenticated;
create policy profiles_read on public.profiles for select to authenticated using (id=auth.uid() or public.is_active_member());
create policy restaurants_read on public.restaurants for select to authenticated using(public.is_active_member());
create policy reviews_read on public.reviews for select to authenticated using(public.is_active_member());
create policy favorites_read on public.favorites for select to authenticated using(public.is_active_member() and user_id=auth.uid());

create function public.create_invite(p_label text,p_email text) returns jsonb language plpgsql security definer set search_path='' as $$
declare code text; entry_id uuid;
begin
 if not public.is_admin() then raise exception 'Nur Administratoren dürfen einladen.' using errcode='42501';end if;
 code:=encode(extensions.gen_random_bytes(24),'hex');
 insert into public.invites(code_hash,label,email,created_by,expires_at)
 values(encode(extensions.digest(code,'sha256'),'hex'),left(trim(coalesce(p_label,'')),80),nullif(lower(trim(coalesce(p_email,''))),''),auth.uid(),now()+interval '7 days')
 returning id into entry_id;
 return jsonb_build_object('id',entry_id,'code',code,'expires_at',now()+interval '7 days');
end;$$;
create function public.list_invites() returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not public.is_admin() then raise exception 'Zugriff verweigert.' using errcode='42501';end if;
 return coalesce((select jsonb_agg(jsonb_build_object('id',id,'label',label,'email',email,'expires_at',expires_at,'claimed_at',claimed_at,'revoked_at',revoked_at) order by created_at desc) from public.invites),'[]'::jsonb);
end;$$;
create function public.revoke_invite(p_id uuid) returns void language plpgsql security definer set search_path='' as $$
begin
 if not public.is_admin() then raise exception 'Zugriff verweigert.' using errcode='42501';end if;
 update public.invites set revoked_at=now() where id=p_id and claimed_at is null and revoked_at is null;
end;$$;
create function public.set_member_active(p_id uuid,p_active boolean) returns void language plpgsql security definer set search_path='' as $$
begin
 if not public.is_admin() or p_id=auth.uid() then raise exception 'Zugriff verweigert.' using errcode='42501';end if;
 update public.profiles set active=p_active where id=p_id and role='member';
end;$$;
create function public.update_profile(p_name text,p_avatar text) returns void language plpgsql security definer set search_path='' as $$
begin
 perform public.require_member();
 if length(trim(coalesce(p_name,''))) not between 1 and 80 then raise exception 'Bitte einen Namen eingeben (1–80 Zeichen).';end if;
 if p_avatar is not null and p_avatar !~ ('^'||auth.uid()::text||'/[0-9a-f-]{36}[.]jpg$') then raise exception 'Ungültiges Profilbild.';end if;
 update public.profiles set display_name=trim(p_name),avatar_key=p_avatar where id=auth.uid();
end;$$;

create function public.clean_restaurant(p jsonb) returns jsonb language plpgsql immutable set search_path='' as $$
declare n text; c text; a text; lat numeric; lng numeric;
begin
 n:=left(trim(coalesce(p->>'name','')),150);
 c:=left(trim(coalesce(p->>'cuisine','')),100);
 a:=left(trim(coalesce(p->>'address','')),350);
 if n='' or c='' then raise exception 'Restaurant und Küche sind erforderlich.';end if;
 lat:=nullif(p->>'lat','')::numeric;lng:=nullif(p->>'lng','')::numeric;
 if (lat is null)<>(lng is null) or (lat is not null and (abs(lat)>85 or abs(lng)>180)) then raise exception 'Ungültiger Standort.';end if;
 return jsonb_build_object('name',n,'cuisine',c,'address',a,'lat',lat,'lng',lng);
end;$$;
create function public.clean_review(p_id uuid,p jsonb) returns jsonb language plpgsql stable set search_path='' as $$
declare vals jsonb; photos jsonb; key text; visit_date text; price_level integer;
begin
 if jsonb_typeof(p->'rating') is distinct from 'array' or jsonb_array_length(p->'rating')<>5 then raise exception 'Ungültige Bewertung.';end if;
 vals:=jsonb_build_array(
  greatest(0,least(40,coalesce((p->'rating'->>0)::integer,0))),
  greatest(0,least(20,coalesce((p->'rating'->>1)::integer,0))),
  greatest(0,least(15,coalesce((p->'rating'->>2)::integer,0))),
  greatest(0,least(15,coalesce((p->'rating'->>3)::integer,0))),
  greatest(0,least(10,coalesce((p->'rating'->>4)::integer,0))));
 photos:=coalesce(p->'photos','[]'::jsonb);
 if jsonb_typeof(photos) is distinct from 'array' or jsonb_array_length(photos)>12 then raise exception 'Maximal 12 Fotos pro Person und Restaurant.';end if;
 for key in select jsonb_array_elements_text(photos) loop
  if key is null or key !~ ('^'||auth.uid()::text||'/'||p_id::text||'/[0-9a-f-]{36}[.](jpg|png|webp|gif|heic|heif)$') then raise exception 'Ungültiger Fotopfad.';end if;
 end loop;
 visit_date:=coalesce(p->>'visit','');
 if visit_date<>'' then
  if visit_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Ungültiges Besuchsdatum.';end if;
  perform visit_date::date;
 end if;
 price_level:=coalesce((p->>'price')::integer,0);
 if price_level not between 0 and 4 then price_level:=0;end if;
 return jsonb_build_object('rating',vals,'scored',coalesce((p->>'scored')::boolean,false),'photos',photos,'visit',visit_date,'price',price_level,'dish',left(trim(coalesce(p->>'dish','')),250),'notes',left(trim(coalesce(p->>'notes','')),5000));
end;$$;
create function public.create_restaurant(p_id uuid,p_data jsonb,p_review jsonb,p_favorite boolean default false) returns void language plpgsql security definer set search_path='' as $$
begin
 perform public.require_member();
 insert into public.restaurants(id,creator_id,data) values(p_id,auth.uid(),public.clean_restaurant(p_data));
 if p_review is not null then insert into public.reviews(restaurant_id,user_id,data) values(p_id,auth.uid(),public.clean_review(p_id,p_review));end if;
 if p_favorite then insert into public.favorites(restaurant_id,user_id) values(p_id,auth.uid());end if;
end;$$;
create function public.edit_restaurant(p_id uuid,p_data jsonb) returns void language plpgsql security definer set search_path='' as $$
begin
 perform public.require_member();
 update public.restaurants set data=public.clean_restaurant(p_data),updated_at=now() where id=p_id and creator_id=auth.uid();
 if not found then raise exception 'Nur der Ersteller darf die Restaurantdaten bearbeiten.' using errcode='42501';end if;
end;$$;
create function public.save_review(p_id uuid,p_review jsonb) returns void language plpgsql security definer set search_path='' as $$
begin
 perform public.require_member();
 perform 1 from public.restaurants where id=p_id for update;
 if not found then raise exception 'Restaurant nicht gefunden.';end if;
 insert into public.reviews(restaurant_id,user_id,data) values(p_id,auth.uid(),public.clean_review(p_id,p_review))
 on conflict(restaurant_id,user_id) do update set data=excluded.data,updated_at=now();
end;$$;
create function public.delete_review(p_id uuid) returns void language plpgsql security definer set search_path='' as $$
begin
 perform public.require_member();
 perform 1 from public.restaurants where id=p_id for update;
 delete from public.reviews where restaurant_id=p_id and user_id=auth.uid();
end;$$;
create function public.delete_restaurant(p_id uuid) returns void language plpgsql security definer set search_path='' as $$
begin
 perform public.require_member();
 perform 1 from public.restaurants where id=p_id and creator_id=auth.uid() for update;
 if not found then raise exception 'Nur der Ersteller darf das Restaurant löschen.' using errcode='42501';end if;
 if exists(select 1 from public.reviews where restaurant_id=p_id and user_id<>auth.uid()) then raise exception 'Andere Mitglieder haben dieses Restaurant bewertet.';end if;
 delete from public.restaurants where id=p_id;
end;$$;
create function public.set_favorite(p_id uuid,p_favorite boolean) returns void language plpgsql security definer set search_path='' as $$
begin
 perform public.require_member();
 if p_favorite then insert into public.favorites(restaurant_id,user_id) values(p_id,auth.uid()) on conflict do nothing;
 else delete from public.favorites where restaurant_id=p_id and user_id=auth.uid();end if;
end;$$;

-- RPC execution rights: explicit allow list, no anon callers.
revoke execute on function public.is_active_member(),public.is_admin(),public.require_member(),public.handle_invited_signup(),public.create_invite(text,text),public.list_invites(),public.revoke_invite(uuid),public.set_member_active(uuid,boolean),public.update_profile(text,text),public.clean_restaurant(jsonb),public.clean_review(uuid,jsonb),public.create_restaurant(uuid,jsonb,jsonb,boolean),public.edit_restaurant(uuid,jsonb),public.save_review(uuid,jsonb),public.delete_review(uuid),public.delete_restaurant(uuid),public.set_favorite(uuid,boolean) from public,anon,authenticated;
grant execute on function public.is_active_member(),public.is_admin(),public.create_invite(text,text),public.list_invites(),public.revoke_invite(uuid),public.set_member_active(uuid,boolean),public.update_profile(text,text),public.create_restaurant(uuid,jsonb,jsonb,boolean),public.edit_restaurant(uuid,jsonb),public.save_review(uuid,jsonb),public.delete_review(uuid),public.delete_restaurant(uuid),public.set_favorite(uuid,boolean) to authenticated;

-- Private Bildspeicher. Alle Mitglieder lesen; nur der Besitzer schreibt/löscht.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('restaurant-photos','restaurant-photos',false,6291456,array['image/jpeg','image/png','image/webp','image/gif','image/heic','image/heif']),
      ('profile-photos','profile-photos',false,2097152,array['image/jpeg']);
create policy popps_photos_read on storage.objects for select to authenticated using (bucket_id in ('restaurant-photos','profile-photos') and public.is_active_member());
create policy popps_photos_insert on storage.objects for insert to authenticated with check (
 bucket_id in ('restaurant-photos','profile-photos') and public.is_active_member() and (storage.foldername(name))[1]=auth.uid()::text
);
create policy popps_photos_delete on storage.objects for delete to authenticated using (
 bucket_id in ('restaurant-photos','profile-photos') and public.is_active_member() and (storage.foldername(name))[1]=auth.uid()::text
);
commit;
