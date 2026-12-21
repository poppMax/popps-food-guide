/* Supabase-backed API facade for a buildless GitHub Pages app. */
(function(){
 'use strict';
 const cfg=window.POPPS_CONFIG||{};
 // Only temporary per-page caches. Never persist private image URLs or bytes to disk.
 const linkCache=new Map(),imageCache=new Map(),inflightImages=new Map(),linkQueue=new Map(),pendingLinks=new Map(),downloadQueue=[];
 let imageGeneration=0,linkTimer=null,imageBytes=0,downloads=0;
 const CACHE_LIMIT=18*1024*1024,CACHE_ITEMS=72,IMAGE_TTL=5*60*1000;
 const cacheKey=(bucket,key)=>bucket+'\n'+key;
 // Original keys are UUIDv4; UUID version 8 is reserved for the associated JPEG thumbnail.
 // Older servers validate this path shape already, so no Pi reinstall or database change is needed.
 function thumbnailKey(key){
  return typeof key==='string'&&/^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif|heic|heif)$/.test(key)
    ?key.replace(/(\/[0-9a-f]{8}-[0-9a-f]{4}-)4([0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12})\.[a-z]+$/,(_,prefix,suffix)=>prefix+'8'+suffix+'.jpg')
    :null;
 }
 function forgetImage(id){const c=imageCache.get(id);if(c){URL.revokeObjectURL(c.url);imageBytes-=c.size;imageCache.delete(id)}}
 function clearImages(){
  imageGeneration++;clearTimeout(linkTimer);linkTimer=null;
  for(const item of pendingLinks.values())item.resolve(null);linkQueue.clear();pendingLinks.clear();
  for(const item of downloadQueue.splice(0))item.resolve(null);
  for(const id of imageCache.keys())forgetImage(id);
  inflightImages.clear();linkCache.clear();
 }
 // Generate a separate small JPEG from an already resized original; failure never prevents upload.
 async function makeThumbnail(file){
  if(typeof document==='undefined'||typeof Image==='undefined')return null;
  let url;
  try{
   url=URL.createObjectURL(file);const img=new Image();img.src=url;await img.decode();
   const scale=Math.min(1,640/Math.max(img.naturalWidth,img.naturalHeight));
   const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
   const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);
   const preview=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.72));
   return preview&&preview.size>0&&preview.size<file.size?preview:null;
  }catch{return null}finally{if(url)URL.revokeObjectURL(url)}
 }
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
 async function signLinks(bucket,keys,map,piOnly=new Set()){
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
   remaining=remaining.filter(key=>!piOnly.has(key));
   if(!remaining.length)continue;
   const result=await client.storage.from(bucket).createSignedUrls(remaining,900);
   if(result.error)continue;
   for(const item of result.data||[])if(item.signedUrl)map.set(item.path,item.signedUrl);
  }
 }
 // Collect links for images entering the viewport in one burst. No list-wide prefetch.
 function requestLink(bucket,key,piOnly=false){
  if(!key||!currentUser||!currentProfile?.active)return Promise.resolve(null);
  const id=cacheKey(bucket,key),old=linkCache.get(id);
  if(old&&old.until>Date.now())return Promise.resolve(old.url);
  linkCache.delete(id);if(pendingLinks.has(id))return pendingLinks.get(id).promise;
  let resolve;const promise=new Promise(r=>resolve=r),item={bucket,key,piOnly,resolve,promise};linkQueue.set(id,item);pendingLinks.set(id,item);
  if(linkTimer===null)linkTimer=setTimeout(flushLinks,18);return promise;
 }
 async function flushLinks(){
  linkTimer=null;const generation=imageGeneration,work=[...linkQueue.values()];linkQueue.clear();
  await Promise.all(['restaurant-photos','profile-photos'].map(async bucket=>{
   const group=work.filter(x=>x.bucket===bucket);if(!group.length)return;
   const map=new Map();
   try{await signLinks(bucket,group.map(x=>x.key),map,new Set(group.filter(x=>x.piOnly).map(x=>x.key)))}catch{}
   for(const item of group){
    const url=generation===imageGeneration?map.get(item.key)||null:null;
    if(generation===imageGeneration){
     const id=cacheKey(bucket,item.key);linkCache.set(id,{url,until:Date.now()+(url?8*60*1000:30*1000)});
    }
    const id=cacheKey(bucket,item.key);if(pendingLinks.get(id)===item)pendingLinks.delete(id);item.resolve(url);
   }
   while(linkCache.size>1200)linkCache.delete(linkCache.keys().next().value);
  }));
 }
 function cachedImage(id){const c=imageCache.get(id);if(!c)return null;if(c.until<=Date.now()){forgetImage(id);return null}imageCache.delete(id);imageCache.set(id,c);return c.url}
 function downloadImage(bucket,key,url,generation){
  if(!url||generation!==imageGeneration)return Promise.resolve(null);
  const id=cacheKey(bucket,key),cached=cachedImage(id);if(cached)return Promise.resolve(cached);
  if(inflightImages.has(id))return inflightImages.get(id);
  const work=new Promise(resolve=>downloadQueue.push({id,url,generation,resolve}));
  inflightImages.set(id,work);work.finally(()=>{if(inflightImages.get(id)===work)inflightImages.delete(id)});pumpDownloads();return work;
 }
 function pumpDownloads(){
  while(downloads<4&&downloadQueue.length){
   const item=downloadQueue.shift();if(item.generation!==imageGeneration){item.resolve(null);continue}
   downloads++;(async()=>{
    let result=null;
    try{
     const res=await fetch(item.url,{cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(20000)});
     if(!res.ok)throw Error('Bild konnte nicht geladen werden.');
     const blob=await res.blob();
     if(!blob.size||!blob.type.startsWith('image/')||blob.size>6*1024*1024)throw Error('Ungültiges Bild.');
     if(item.generation!==imageGeneration)return;
     // Keep only a bounded in-memory cache during the current authenticated page session.
     result=URL.createObjectURL(blob);
     imageCache.set(item.id,{url:result,size:blob.size,until:Date.now()+IMAGE_TTL});imageBytes+=blob.size;
     while(imageBytes>CACHE_LIMIT||imageCache.size>CACHE_ITEMS)forgetImage(imageCache.keys().next().value);
    }catch{if(item.generation===imageGeneration)result=item.url} // e.g. older browser/CORS: use the protected link directly.
    finally{item.resolve(item.generation===imageGeneration?result:null);downloads--;pumpDownloads()}
   })();
  }
 }
 async function getImage(bucket,key,preview=false){
  if(!key||!currentUser||!currentProfile?.active)return null;
  const generation=imageGeneration,thumb=preview&&bucket==='restaurant-photos'&&photoApi?thumbnailKey(key):null;
  if(thumb){
   const cached=cachedImage(cacheKey(bucket,thumb));if(cached)return cached;
   // Request the two candidate links together; do not download the full image if the preview exists.
   const [small,full]=await Promise.all([requestLink(bucket,thumb,true),requestLink(bucket,key)]);
   if(generation!==imageGeneration)return null;
   if(small)return downloadImage(bucket,thumb,small,generation);
   return downloadImage(bucket,key,full,generation);
  }
  const cached=cachedImage(cacheKey(bucket,key));if(cached)return cached;
  const url=await requestLink(bucket,key);return downloadImage(bucket,key,url,generation);
 }
 async function profile(){
  if(!ready)throw Error('Bitte zuerst Supabase in docs/config.js konfigurieren.');
  const result=await client.auth.getUser();if(result.error||!result.data.user){clearImages();currentUser=currentProfile=null;return null}
  if(currentUser?.id!==result.data.user.id)clearImages();currentUser=result.data.user;
  currentProfile=check(await client.from('profiles').select('id,display_name,avatar_key,role,active').eq('id',currentUser.id).maybeSingle());
  if(!currentProfile||!currentProfile.active){clearImages();throw Error('Dein Konto hat keinen aktiven Zugang.')}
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
   if(photoApi){
    const thumb=thumbnailKey(path),preview=thumb?await makeThumbnail(f):null;
    if(preview)try{await uploadPhoto('restaurant-photos',thumb,preview)}catch{} // Original already saved; preview is optional.
   }
  }
  return {...raw,photos:[...keep,...uploaded]};
 }
 async function remove(bucket,keys){
  if(!keys.length)return;
  // Called only for explicit removals or uncommitted uploads; the migration itself never deletes originals.
  if(photoApi)for(const key of keys){
   const thumb=bucket==='restaurant-photos'?thumbnailKey(key):null;
   for(const path of [key,thumb].filter(Boolean)){
    try{await piRequest(fileRoute(bucket,path),{method:'DELETE'})}catch{}
    const id=cacheKey(bucket,path);forgetImage(id);linkCache.delete(id);
   }
  }
  try{await client.storage.from(bucket).remove(keys)}catch{}
  for(const key of keys){const id=cacheKey(bucket,key);forgetImage(id);linkCache.delete(id)}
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
  getImage,clearImages,
  async signUp(email,password,name,code){return check(await client.auth.signUp({email,password,options:{data:{display_name:name,invite_code:code.trim().toLowerCase()},emailRedirectTo:baseUrl()}}))},
  async signIn(email,password){return check(await client.auth.signInWithPassword({email,password}))},
  async signOut(){clearImages();currentUser=currentProfile=null;cached=[];await client.auth.signOut()},
  async reset(email){check(await client.auth.resetPasswordForEmail(email,{redirectTo:baseUrl()}))},
  async newPassword(password){check(await client.auth.updateUser({password}))}
 };
})();
