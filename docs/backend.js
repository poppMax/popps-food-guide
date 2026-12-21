/* Supabase-backed API facade for a buildless GitHub Pages app. */
(function(){
 'use strict';
 const cfg=window.POPPS_CONFIG||{};
 const photoLinks=new Map(),avatarLinks=new Map();
 let client=null,currentUser=null,currentProfile=null;
 const isPublicKey=key=>{
  if(typeof key!=='string')return false;
  if(key.startsWith('sb_publishable_'))return key.length>20;
  try {const payload=key.split('.')[1];return JSON.parse(atob(payload.replace(/-/g,'+').replace(/_/g,'/'))).role==='anon'}catch{return false}
 };
 const ready=!!(window.supabase&&/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(cfg.supabaseUrl||'')&&!String(cfg.supabaseUrl).includes('DEIN-')&&isPublicKey(cfg.supabasePublishableKey));
 window.POPPS_RECOVERY=window.location.hash.includes('type=recovery');
 if(ready)client=window.supabase.createClient(cfg.supabaseUrl,cfg.supabasePublishableKey,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}});
 const baseUrl=()=>new URL('./',window.location.href).href;
 const check=r=>{if(r.error)throw Error(r.error.message||'Anfrage fehlgeschlagen.');return r.data};
 // The endpoint is explicitly configured after the Raspberry Pi is tested.
 const photoApi=(()=>{try{const u=new URL(String(window.PILZI_PHOTO_API||''));return u.protocol==='https:'&&u.hostname.endsWith('.ts.net')&&!u.username&&!u.password&&!u.port&&u.pathname==='/'&&!u.search&&!u.hash?u.origin:''}catch{return ''}})();
 async function piRequest(route,{method='GET',body,contentType}={}){
  const session=check(await client.auth.getSession());
  const token=session?.session?.access_token;if(!token)throw Error('Bitte neu anmelden.');
  const headers={Authorization:'Bearer '+token};if(contentType)headers['Content-Type']=contentType;
  let res;
  try{res=await fetch(photoApi+route,{method,headers,body,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(25000)})}catch{throw Error('Der Raspberry-Pi-Bildspeicher ist derzeit nicht erreichbar. Bitte später erneut versuchen.')}
  const reply=await res.json().catch(()=>({}));if(!res.ok)throw Error(reply.error||'Bildspeicher-Anfrage fehlgeschlagen.');
  return reply;
 }
 const fileRoute=(bucket,key)=>'/v1/file?'+new URLSearchParams({bucket,key});
 async function uploadPhoto(bucket,key,file){
  if(photoApi){await piRequest(fileRoute(bucket,key),{method:'PUT',body:file,contentType:file.type});return}
  check(await client.storage.from(bucket).upload(key,file,{contentType:file.type,upsert:false}));
 }
 const sum=rv=>(rv.rating||[]).reduce((a,b)=>a+Number(b||0),0);
 const isLegacy=rv=>Array.isArray(rv?.rating)&&rv.rating.length===5;
 const isCurrent=rv=>Array.isArray(rv?.rating)&&rv.rating.length===8;
 // Keep the original values and scale only the comparable overall score.
 const comparableScore=rv=>rv.scored?(isLegacy(rv)?sum(rv)*.4:isCurrent(rv)?sum(rv):null):null;
 const rpc=async(name,args={})=>check(await client.rpc(name,args));
 const table=async(name,fields,order)=>{const all=[];for(let i=0;;i+=500){let q=client.from(name).select(fields).order(order||'id',{ascending:true}).range(i,i+499);const rows=check(await q);all.push(...rows);if(rows.length<500)return all}};
 async function signLinks(bucket,keys,map){
  const unique=[...new Set(keys.filter(Boolean))];
  for(let i=0;i<unique.length;i+=75){
   const batch=unique.slice(i,i+75);let remaining=batch;
   if(photoApi){
    try{
     const reply=await piRequest('/v1/links',{method:'POST',contentType:'application/json',body:JSON.stringify({bucket,keys:batch})});
     const seen=new Set();
     for(const item of reply.links||[]){
      if(batch.includes(item.path)&&typeof item.url==='string'&&item.url.startsWith('/v1/image?')){map.set(item.path,photoApi+item.url);seen.add(item.path)}
     }
     remaining=batch.filter(key=>!seen.has(key));
    }catch{} // Old originals stay available from Supabase if the Pi is offline.
   }
   if(!remaining.length)continue;
   const result=await client.storage.from(bucket).createSignedUrls(remaining,900);
   if(result.error)continue;
   for(const item of result.data||[])if(item.signedUrl)map.set(item.path,item.signedUrl);
  }
 }
 async function profile(){
  if(!ready)throw Error('Bitte zuerst Supabase in docs/config.js konfigurieren.');
  const result=await client.auth.getUser();if(result.error||!result.data.user){currentUser=currentProfile=null;return null}
  currentUser=result.data.user;
  currentProfile=check(await client.from('profiles').select('id,display_name,avatar_key,role,active').eq('id',currentUser.id).maybeSingle());
  if(!currentProfile||!currentProfile.active)throw Error('Dein Konto hat keinen aktiven Zugang.');
  if(currentProfile.avatar_key)await signLinks('profile-photos',[currentProfile.avatar_key],avatarLinks);
  return currentProfile;
 }
 function aggregate(rows,reviewRows,favorites,profiles,uid){
  const members=new Map(profiles.map(p=>[p.id,p]));
  const favs=new Set(favorites.map(f=>f.restaurant_id));
  const groups=new Map();
  for(const item of reviewRows){if(!groups.has(item.restaurant_id))groups.set(item.restaurant_id,[]);groups.get(item.restaurant_id).push(item)}
  return rows.map(row=>{
   const user=members.get(row.creator_id);
   const revs=(groups.get(row.id)||[]).map(r=>{
    const author=members.get(r.user_id);
    return {...r.data,photos:r.data.photos||[],displayName:author?.display_name||'Mitglied',avatarKey:author?.avatar_key||null,mine:r.user_id===uid,updatedAt:r.updated_at};
   }).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
   const rated=revs.filter(r=>comparableScore(r)!==null),current=rated.filter(isCurrent),prices=revs.filter(r=>r.price).map(r=>r.price);
   const avg=(items,fn)=>items.length?Math.round(items.reduce((n,r)=>n+fn(r),0)/items.length*10)/10:null;
   return {...row.data,id:row.id,createdBy:user?.display_name||'Mitglied',canEdit:row.creator_id===uid,
    canDelete:row.creator_id===uid&&!revs.some(r=>!r.mine),updatedAt:[row.updated_at,...revs.map(r=>r.updatedAt)].sort().at(-1),
    favorite:favs.has(row.id),photos:[...new Set(revs.flatMap(r=>r.photos))],
    visit:revs.map(r=>r.visit).filter(Boolean).sort().at(-1)||'',price:prices.length?Math.round(prices.reduce((a,b)=>a+b,0)/prices.length):0,
    scored:rated.length>0,average:avg(rated,comparableScore),rating:Array.from({length:8},(_,i)=>avg(current,r=>Number(r.rating[i]))),
    currentRatingCount:current.length,legacyRatingCount:rated.length-current.length,
    reviewCount:revs.length,ratingCount:rated.length,reviews:revs,mine:revs.find(r=>r.mine)||null};
  });
 }
 let cached=[];
 async function list(){
  if(!await profile())throw Error('Bitte anmelden.');
  const [rows,reviews,fac,profiles]=await Promise.all([table('restaurants','id,creator_id,data,updated_at','id'),table('reviews','restaurant_id,user_id,data,updated_at','restaurant_id'),table('favorites','restaurant_id','restaurant_id'),table('profiles','id,display_name,avatar_key,active,role','id')]);
  cached=aggregate(rows,reviews,fac,profiles,currentUser.id);
  await Promise.all([signLinks('restaurant-photos',cached.flatMap(r=>r.photos),photoLinks),signLinks('profile-photos',profiles.map(r=>r.avatar_key),avatarLinks)]);
  return {user:{name:currentProfile.display_name},restaurants:cached};
 }
 const ext={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','image/heic':'heic','image/heif':'heif'};
 async function uploadReviewPhotos(id,form,raw,old,uploaded){
  const keep=[...new Set((raw.photos||[]).filter(p=>(old?.photos||[]).includes(p)))];
  const files=form.getAll('photos').filter(f=>typeof f!=='string'&&f.size>0);
  if(keep.length+files.length>12||files.reduce((s,f)=>s+f.size,0)>24*1024*1024)throw Error('Maximal 12 Fotos bzw. 24 MB pro Upload.');
  for(const f of files){if(!ext[f.type]||f.size>6*1024*1024)throw Error('Nicht unterstütztes Bild oder größer als 6 MB.');
   const path=currentUser.id+'/'+id+'/'+crypto.randomUUID()+'.'+ext[f.type];
   await uploadPhoto('restaurant-photos',path,f);
   uploaded.push(path);
  }
  return {...raw,photos:[...keep,...uploaded]};
 }
 async function remove(bucket,keys){
  if(!keys.length)return;
  // Called only for explicit removals or uncommitted uploads; the migration itself never deletes originals.
  if(photoApi)for(const key of keys){try{await piRequest(fileRoute(bucket,key),{method:'DELETE'})}catch{}}
  try{await client.storage.from(bucket).remove(keys)}catch{}
  for(const key of keys){(bucket==='profile-photos'?avatarLinks:photoLinks).delete(key)}
 }
 async function api(url,options={}){
  if(url==='/api/restaurants')return list();
  const match=url.match(/^\/api\/restaurants\/([0-9a-f-]{36})(?:\/(review|favorite))?$/i);
  if(!match)throw Error('Ungültige Anfrage.');
  if(!await profile())throw Error('Bitte anmelden.');
  const [,id,action]=match,method=options.method||'GET',previous=cached.find(r=>r.id===id);
  if(action==='favorite'&&method==='PUT')await rpc('set_favorite',{p_id:id,p_favorite:JSON.parse(options.body).favorite});
  else if(method==='DELETE'){
   if(action==='review'){await rpc('delete_review',{p_id:id});await remove('restaurant-photos',previous?.mine?.photos||[])}
   else{await rpc('delete_restaurant',{p_id:id});await remove('restaurant-photos',previous?.mine?.photos||[]);await list();return {ok:true}}
  }else if(method==='PUT'){
   const form=options.body,raw=JSON.parse(form.get('data')||'{}');
   if(!action&&previous)await rpc('edit_restaurant',{p_id:id,p_data:raw});
   else{
    const uploaded=[],old=previous?.mine;
    let review;
    try{
     review=await uploadReviewPhotos(id,form,raw,old,uploaded);
     if(action==='review')await rpc('save_review',{p_id:id,p_review:review});
     else {
      const hasReview=review.scored||review.visit||review.price||review.dish||review.notes||review.photos.length;
      await rpc('create_restaurant',{p_id:id,p_data:raw,p_review:hasReview?review:null,p_favorite:raw.favorite===true});
     }
    }catch(e){ // Only clean newly uploaded objects if the database definitely did not retain them.
     try{
      const latest=check(await client.from('reviews').select('data').eq('restaurant_id',id).eq('user_id',currentUser.id).maybeSingle());
      await remove('restaurant-photos',uploaded.filter(k=>!(latest?.data?.photos||[]).includes(k)));
     }catch{}
     throw e;
    }
    await remove('restaurant-photos',(old?.photos||[]).filter(p=>!review.photos.includes(p)));
   }
  }else throw Error('Ungültige Anfrage.');
  const latest=await list();const item=latest.restaurants.find(r=>r.id===id);if(!item)throw Error('Restaurant nicht gefunden.');return item;
 }
 async function saveProfile(name,avatar,removeAvatar=false){
  const me=await profile(),old=me.avatar_key;let path=old;
  if(avatar){if(avatar.type!=='image/jpeg'||avatar.size>2097152)throw Error('Profilbild muss JPEG und kleiner als 2 MB sein.');
   path=currentUser.id+'/'+crypto.randomUUID()+'.jpg';
   await uploadPhoto('profile-photos',path,avatar);
  }else if(removeAvatar)path=null;
  try{await rpc('update_profile',{p_name:name,p_avatar:path})}catch(e){if(path&&path!==old){try{const latest=check(await client.from('profiles').select('avatar_key').eq('id',currentUser.id).maybeSingle());if(latest&&latest.avatar_key!==path)await remove('profile-photos',[path])}catch{}}throw e}
  if(old&&old!==path)await remove('profile-photos',[old]);
  return profile();
 }
 window.Popps={ready,client,baseUrl,profile,api,rpc,aggregate,saveProfile,isLegacy,comparableScore,
  members:()=>table('profiles','id,display_name,avatar_key,role,active,created_at','id'),
  photoUrl:key=>photoLinks.get(key)||'assets/icon.svg?v=pilzi',
  avatarUrl:key=>avatarLinks.get(key)||'assets/icon.svg?v=pilzi',
  async signUp(email,password,name,code){return check(await client.auth.signUp({email,password,options:{data:{display_name:name,invite_code:code.trim().toLowerCase()},emailRedirectTo:baseUrl()}}))},
  async signIn(email,password){return check(await client.auth.signInWithPassword({email,password}))},
  async signOut(){await client.auth.signOut();currentUser=currentProfile=null;photoLinks.clear();avatarLinks.clear();cached=[]},
  async reset(email){check(await client.auth.resetPasswordForEmail(email,{redirectTo:baseUrl()}))},
  async newPassword(password){check(await client.auth.updateUser({password}))}
 };
})();
