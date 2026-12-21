/* Own email/password registration, private invite links, and admin/member controls. */
let accountProfile=null,authMode='login',avatarFile=null,avatarRemoval=false,avatarObjectUrl=null;
let inviteCode=new URL(location.href).searchParams.get('invite')||'';
let recovery=window.POPPS_RECOVERY||location.hash.includes('type=recovery');
if(inviteCode){const u=new URL(location.href);u.searchParams.delete('invite');history.replaceState(null,'',u.href)}
const field=(id,label,type,extra='')=>'<div class="field"><label for="'+id+'">'+label+'</label><input id="'+id+'" type="'+type+'" '+extra+' required></div>';
function authMessage(message='',err=false){
 $('authMessage').innerHTML=message?'<p class="auth-note '+(err?'error':'')+'">'+esc(message)+'</p>':'';
}
function appInert(value){for(const node of document.querySelectorAll('.sidebar,.mobile-header,.app,.bottom-nav'))node.inert=value;}
function showAuth(mode='login',message='',err=false){
 authMode=mode;appInert(true);$('authScreen').classList.remove('hidden');document.body.style.overflow='hidden';authMessage(message,err);
 const titles={login:'Anmelden',signup:'Konto erstellen',reset:'Passwort zurücksetzen',newPassword:'Neues Passwort',setup:'Einrichtung erforderlich'};
 $('authTitle').textContent=titles[mode];
 $('authSubtitle').textContent=mode==='signup'?'Erstelle dein eigenes Konto mit einer persönlichen Einladung.':mode==='setup'?'GitHub Pages ist bereit. Verbinde als Nächstes dein Supabase-Projekt.':'Euer privater Restaurantführer.';
 const labels={login:'Anmelden',signup:'Konto erstellen',reset:'Reset-Link senden',newPassword:'Passwort speichern'};
 const email=field('authEmail','E-Mail-Adresse','email','autocomplete="email"');
 const password=field('authPassword','Passwort','password','autocomplete="'+(mode==='login'?'current-password':'new-password')+'" minlength="'+(mode==='login'?1:10)+'"');
 $('authForm').innerHTML=mode==='setup'?'<p class="notice">Öffne docs/config.js und trage die Supabase-Projekt-URL und den öffentlichen Publishable Key ein. Die vollständige Anleitung liegt im Projekt-README.</p>':
 (mode==='signup'?field('authName','Benutzername','text','autocomplete="nickname" maxlength="80"'):'')+
 (mode==='newPassword'?'':email)+(mode==='reset'?'':password)+
 (mode==='signup'||mode==='newPassword'?field('authConfirm','Passwort wiederholen','password','autocomplete="new-password" minlength="10"'):'')+
 (mode==='signup'?field('authInvite','Einladungscode','text','autocomplete="off" spellcheck="false" maxlength="48"'):'')+
 '<button type="submit" class="primary full" id="authSubmit">'+labels[mode]+'</button>';
 if(mode==='signup')$('authInvite').value=inviteCode;
 $('authLinks').innerHTML=mode==='setup'?'':mode==='login'?'<button type="button" class="plain" data-authmode="signup">Konto mit Einladung erstellen</button><button type="button" class="plain" data-authmode="reset">Passwort vergessen?</button>':mode!=='newPassword'?'<button type="button" class="plain" data-authmode="login">Zurück zur Anmeldung</button>':'';
}
async function enterApp(){
 const p=await Popps.profile();
 if(!p){showAuth(inviteCode?'signup':'login');return}
 accountProfile=p;appInert(false);$('authScreen').classList.add('hidden');document.body.style.overflow='';
 $('accountName').textContent=p.display_name;$('mobileAccount').textContent=p.display_name;
 for(const id of ['accountAvatar','mobileAvatar'])setLazyPhoto($(id),p.avatar_key,'profile-photos');
 await load();
}
async function initAccount(){
 if(!Popps.ready){showAuth('setup');return}
 Popps.client.auth.onAuthStateChange((event)=>{
  if(event==='PASSWORD_RECOVERY'){recovery=true;setTimeout(()=>showAuth('newPassword'),0)}
  if(event==='SIGNED_OUT'){setTimeout(()=>{Popps.clearImages();clearVisiblePhotos();records=[];accountProfile=null;render();showAuth('login')},0)}
 });
 try{
  if(recovery){showAuth('newPassword');return}
  await enterApp();
 }catch(e){showAuth(inviteCode?'signup':'login',e.message,true)}
}
$('authLinks').onclick=e=>{const b=e.target.closest('[data-authmode]');if(b)showAuth(b.dataset.authmode)};
$('authForm').onsubmit=async e=>{
 e.preventDefault();const button=$('authSubmit');if(!button||button.disabled)return;button.disabled=true;const original=button.textContent;button.textContent='Bitte warten …';authMessage();
 try{
  const email=$('authEmail')?.value.trim(),password=$('authPassword')?.value;
  if((authMode==='signup'||authMode==='newPassword')&&password!==$('authConfirm').value)throw Error('Die Passwörter stimmen nicht überein.');
  if(authMode==='signup'){
   const name=$('authName').value.trim(),code=$('authInvite').value.trim();
   if(!/^[a-f0-9]{48}$/i.test(code))throw Error('Bitte gib einen gültigen Einladungscode ein.');
   const result=await Popps.signUp(email,password,name,code);inviteCode='';
   if(result.session)await enterApp();else showAuth('login','Bestätige deine E-Mail-Adresse über den zugesandten Link und melde dich danach an.');
  }else if(authMode==='login'){await Popps.signIn(email,password);await enterApp()}
  else if(authMode==='reset'){await Popps.reset(email);showAuth('login','Wenn das Konto existiert, erhältst du einen Link zum Zurücksetzen deines Passworts.')}
  else if(authMode==='newPassword'){await Popps.newPassword(password);recovery=false;await enterApp()}
 }catch(e){const msg=/database error saving new user|invitation/i.test(e.message)?'Einladung ungültig, abgelaufen oder bereits verwendet. Prüfe deinen Code und die E-Mail-Adresse.':e.message;authMessage(msg,true)}
 finally{if(button.isConnected){button.disabled=false;button.textContent=original}}
};
async function signOut(){
 closeAccount();closeDetail();closeEditor();
 try{if(Popps.ready)await Popps.signOut()}catch{}
 clearVisiblePhotos();records=[];accountProfile=null;myName='';render();showAuth('login');
}
function closeAccount(){$('accountOverlay').classList.remove('open');document.body.style.overflow=$('authScreen').classList.contains('hidden')?'':'hidden';if(avatarObjectUrl)URL.revokeObjectURL(avatarObjectUrl);avatarObjectUrl=null;avatarFile=null}
async function openAccount(){
 try{
  accountProfile=await Popps.profile();if(!accountProfile){showAuth('login');return}
  avatarFile=null;avatarRemoval=false;$('avatarInput').value='';
  $('profileName').value=accountProfile.display_name;setLazyPhoto($('profilePreview'),accountProfile.avatar_key,'profile-photos');
  $('accountOverlay').classList.add('open');document.body.style.overflow='hidden';$('accountBody').scrollTop=0;
  $('adminSection').classList.toggle('hidden',accountProfile.role!=='admin');
  $('inviteResult').classList.add('hidden');$('inviteLink').value='';
  if(accountProfile.role==='admin')await refreshAdmin();
 }catch(e){toast(e.message)}
}
$('avatarInput').onchange=async()=>{
 const file=$('avatarInput').files[0];if(!file)return;
 try{
  const url=URL.createObjectURL(file),img=new Image();img.src=url;
  try{await img.decode()}finally{URL.revokeObjectURL(url)}
  const canvas=document.createElement('canvas'),s=Math.min(img.naturalWidth,img.naturalHeight);canvas.width=canvas.height=512;
  const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,512,512);ctx.drawImage(img,(img.naturalWidth-s)/2,(img.naturalHeight-s)/2,s,s,0,0,512,512);
  avatarFile=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.84));if(!avatarFile)throw Error('Bild konnte nicht verarbeitet werden.');
  avatarRemoval=false;if(avatarObjectUrl)URL.revokeObjectURL(avatarObjectUrl);avatarObjectUrl=URL.createObjectURL(avatarFile);cancelLazyPhoto($('profilePreview'));$('profilePreview').src=avatarObjectUrl;
 }catch(e){toast(e.message)}
};
$('removeAvatar').onclick=()=>{avatarFile=null;avatarRemoval=true;$('avatarInput').value='';cancelLazyPhoto($('profilePreview'));$('profilePreview').src=PHOTO_PLACEHOLDER};
$('profileForm').onsubmit=async e=>{
 e.preventDefault();const b=$('saveProfile');b.disabled=true;
 try{
  accountProfile=await Popps.saveProfile($('profileName').value,avatarFile,avatarRemoval);
  $('accountName').textContent=accountProfile.display_name;$('mobileAccount').textContent=accountProfile.display_name;
  for(const id of ['accountAvatar','mobileAvatar','profilePreview'])setLazyPhoto($(id),accountProfile.avatar_key,'profile-photos');
  avatarFile=null;avatarRemoval=false;$('avatarInput').value='';if(avatarObjectUrl)URL.revokeObjectURL(avatarObjectUrl);avatarObjectUrl=null;
  await load();toast('Profil gespeichert');
 }catch(e){toast(e.message)}finally{b.disabled=false}
};
async function refreshAdmin(){
 try{
  const [members,invites]=await Promise.all([Popps.members(),Popps.rpc('list_invites')]);
  $('memberList').innerHTML=members.map(m=>'<div class="member-row"><div class="member-info"><strong>'+esc(m.display_name)+'</strong><p class="notice">'+(m.role==='admin'?'Administrator':m.active?'Aktives Mitglied':'Gesperrt')+'</p></div>'+(m.role==='member'?'<button class="'+(m.active?'danger':'secondary')+'" data-member="'+m.id+'" data-active="'+(!m.active)+'">'+(m.active?'Sperren':'Freigeben')+'</button>':'')+'</div>').join('');
  $('inviteList').innerHTML=invites.length?'<h3 class="section-title">Einladungen</h3>'+invites.map(i=>{
   const used=i.claimed_at,revoked=i.revoked_at,expired=new Date(i.expires_at)<new Date(),status=used?'Verwendet':revoked?'Widerrufen':expired?'Abgelaufen':'Offen bis '+new Date(i.expires_at).toLocaleDateString('de-DE');
   return '<div class="invitation-info"><div class="inline-row" style="justify-content:space-between"><strong>'+esc(i.label||'Einladung')+'</strong>'+(!used&&!revoked&&!expired?'<button class="secondary" data-revoke="'+i.id+'" style="padding:7px 10px;min-height:35px;font-size:13px">Widerrufen</button>':'')+'</div><p class="notice">'+esc(i.email||'Keine E-Mail-Bindung')+' · '+esc(status)+'</p></div>';
  }).join(''):'';
 }catch(e){toast(e.message)}
}
$('inviteForm').onsubmit=async e=>{
 e.preventDefault();const b=$('createInvite');b.disabled=true;
 try{
  const invite=await Popps.rpc('create_invite',{p_label:$('inviteLabel').value,p_email:$('inviteEmail').value});
  const link=new URL(Popps.baseUrl());link.searchParams.set('invite',invite.code);
  $('inviteLink').value=link.href;$('inviteResult').classList.remove('hidden');$('inviteForm').reset();await refreshAdmin();toast('Einladung erstellt');
 }catch(e){toast(e.message)}finally{b.disabled=false}
};
$('copyInvite').onclick=async()=>{try{await navigator.clipboard.writeText($('inviteLink').value);toast('Einladungslink kopiert')}catch{$('inviteLink').select();toast('Link markieren und kopieren')}};
$('shareInvite').onclick=async()=>{if(navigator.share){try{await navigator.share({title:'Einladung zu PILZI',url:$('inviteLink').value})}catch{}}else $('copyInvite').click()};
$('adminSection').onclick=async e=>{
 const b=e.target.closest('[data-member],[data-revoke]');if(!b)return;
 b.disabled=true;try{
  if(b.dataset.member){if(!confirm(b.dataset.active==='true'?'Mitglied wieder freigeben?':'Mitglied sperren? Seine bestehenden Beiträge bleiben erhalten.'))return;await Popps.rpc('set_member_active',{p_id:b.dataset.member,p_active:b.dataset.active==='true'});}
  if(b.dataset.revoke){if(!confirm('Diese Einladung widerrufen?'))return;await Popps.rpc('revoke_invite',{p_id:b.dataset.revoke})}
  await refreshAdmin();
 }catch(e){toast(e.message)}finally{b.disabled=false}
};
initAccount();

// Private, session-bound JSON import. The list itself never becomes part of GitHub Pages.
(()=>{
 const get=id=>document.getElementById(id);
 const ui={file:get('importFile'),input:get('importText'),preview:get('importPreview'),confirm:get('importConfirm'),status:get('importStatus'),details:get('importDetails')};
 if(!ui.file)return;
 let pending=null,busy=false;
 const norm=s=>String(s||'').toLowerCase().replace(/ß/g,'ss').normalize('NFKD').replace(/\p{M}/gu,'').replace(/[^a-z0-9]/g,'');
 const key=r=>norm(r.name);
 function reset(){pending=null;ui.confirm.disabled=true;ui.details.replaceChildren();ui.status.textContent='';}
 function report(message){ui.status.textContent=message;}
 function detail(lines){ui.details.replaceChildren(...lines.map(line=>{const p=document.createElement('p');p.className='notice';p.textContent=line;return p}));}
 function validate(raw){
  const list=JSON.parse(raw);
  if(!Array.isArray(list)||!list.length||list.length>500)throw Error('Bitte eine JSON-Liste mit 1–500 Restaurants auswählen.');
  return list.map((r,i)=>{
   const fail=()=>{throw Error('Ungültiger Eintrag in Zeile '+(i+1)+'.')};
   if(!r||typeof r.name!=='string'||typeof r.address!=='string'||typeof r.cuisine!=='string')fail();
   const name=r.name.trim(),address=r.address.trim(),cuisine=r.cuisine.trim();
   if(!name||!address||!cuisine||name.length>150||address.length>350||cuisine.length>100)fail();
   const lat=r.lat??null,lng=r.lng??null,price=r.price??0;
   if((lat===null)!==(lng===null)||lat!==null&&(!Number.isFinite(lat)||Math.abs(lat)>85||!Number.isFinite(lng)||Math.abs(lng)>180)||!Number.isInteger(price)||price<0||price>4)fail();
   return {name,address,cuisine,lat,lng,price};
  });
 }
 async function admin(){const p=await Popps.profile();if(!p||p.role!=='admin'||!p.active)throw Error('Nur aktive Administratoren dürfen diese Importfunktion verwenden.');return p;}
 async function partition(list){
  await admin();
  const current=(await Popps.api('/api/restaurants')).restaurants;
  const seen=new Set(current.map(key)),fresh=[],dups=[];
  // Conservative name-based check; never overwrite another user's existing restaurant.
  for(const r of list){const k=key(r);if(!k||seen.has(k)){dups.push(r);continue}seen.add(k);fresh.push(r)}
  return {fresh,dups};
 }
 async function uuid(r){
  const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('pilzi-import-v1:'+key(r)+'|'+norm(r.address))));
  const a=bytes.slice(0,16);a[6]=(a[6]&15)|0x50;a[8]=(a[8]&63)|0x80;
  const h=Array.from(a,x=>x.toString(16).padStart(2,'0')).join('');
  return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);
 }
 ui.input.addEventListener('input',reset);
 ui.file.addEventListener('change',async()=>{
  reset();const f=ui.file.files?.[0];if(!f)return;
  try{if(f.size>1000000)throw Error('Datei ist zu groß.');ui.input.value=await f.text();report('Datei geladen. Bitte Vorschau prüfen.')}catch(e){report(e.message)}
 });
 ui.preview.onclick=async()=>{
  if(busy)return;reset();ui.preview.disabled=true;
  try{
   const list=validate(ui.input.value);const {fresh,dups}=await partition(list);
   pending=list;ui.confirm.disabled=!fresh.length;
   report(fresh.length+' neue Restaurants · '+dups.length+' bereits vorhanden / doppelt · '+fresh.filter(r=>!r.price).length+' ohne Preisniveau.');
   detail([...dups.map(r=>'Übersprungen: '+r.name),...fresh.map(r=>'Neu: '+r.name+' – '+r.address)]);
  }catch(e){report(e.message)}finally{ui.preview.disabled=false;}
 };
 ui.confirm.onclick=async()=>{
  if(busy||!pending)return;
  busy=true;ui.confirm.disabled=ui.preview.disabled=ui.input.disabled=ui.file.disabled=true;
  const failures=[];let added=0,skipped=0;
  try{
   const {fresh,dups}=await partition(pending);skipped=dups.length;
   for(const r of fresh){
    report('Import läuft: '+(added+failures.length)+' / '+fresh.length+' · '+skipped+' übersprungen.');
    try{
     if(!accountProfile||accountProfile.role!=='admin')throw Error('Anmeldung beendet.');
     const {price,...data}=r;
     await Popps.rpc('create_restaurant',{p_id:await uuid(r),p_data:data,
      p_review:price?{rating:[0,0,0,0,0,0,0,0],scored:false,photos:[],price,visit:'',dish:'',notes:''}:null,p_favorite:false});
     added++;
    }catch(e){failures.push(r.name+': '+e.message)}
   }
   await load();
   report(added+' hinzugefügt · '+skipped+' übersprungen · '+failures.length+' Fehler.');
   detail(failures);
  }catch(e){report('Import unterbrochen: '+added+' hinzugefügt. '+e.message)}
  finally{pending=null;busy=false;ui.preview.disabled=ui.input.disabled=ui.file.disabled=false;ui.confirm.disabled=true;}
 };
})();
