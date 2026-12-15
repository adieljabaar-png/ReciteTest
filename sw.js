// Bump version whenever index.html or manifest.json changes so browsers auto-update on open.
const SW_VERSION='2026-12-15-v5';

// Public key only (safe to publish). It must match VAPID_PUBLIC_KEY in index.html and in Vercel.
const VAPID_PUBLIC_KEY='BHpU2OJZjHoYab_-F8I369UTsJjx9ArleSiggsdQ2dcch4mTQFQLTEvanyto6J5f8xFh-tshGyGsJNiDj9xy1aE';

// User download caches to preserve (never delete offline audio or user data).
// Prayer settings, History tab, bookmarks, and downloaded Quran/Tafseer text live in
// localStorage / IndexedDB, which Cache API cleanup never touches.
const PRESERVED_CACHES=['qc-audio'];

function isPreservedCache(name){
 return PRESERVED_CACHES.some(prefix=>name===prefix||name.startsWith(prefix+'-'));
}

async function clearStalePageCaches(){
 if(!('caches' in self))return;
 const keys=await caches.keys();
 await Promise.all(keys.map(key=>isPreservedCache(key)?Promise.resolve(false):caches.delete(key)));
}

// Start using a new version of this file straight away and clear stale page caches.
self.addEventListener('install',event=>{
 event.waitUntil(Promise.all([clearStalePageCaches(),self.skipWaiting()]));
});

self.addEventListener('activate',event=>{
 event.waitUntil((async()=>{
  await clearStalePageCaches();
  await self.clients.claim();
 })());
});

// Always fetch fresh HTML / page navigations from the network so Back navigation
// does not load stale cached files, while leaving audio/media/API requests untouched.
self.addEventListener('fetch',event=>{
 const req=event.request;
 if(req.method!=='GET')return;
 const url=new URL(req.url);
 if(url.origin!==self.location.origin)return;
 const isManifest=req.destination==='manifest'||url.pathname.endsWith('manifest.json');
 const isPageNav=req.mode==='navigate'||(req.headers.get('accept')||'').includes('text/html')||url.pathname==='/'||url.pathname.endsWith('.html');
 if(!isPageNav&&!isManifest)return;
 event.respondWith((async()=>{
  try{
   return await fetch(req.url,{cache:'no-store',credentials:'same-origin'});
  }catch(_){
   return fetch(req);
  }
 })());
});

// Allow the page to request stale cache cleanup / shell sync on open without touching user data/downloads.
self.addEventListener('message',event=>{
 if(event.data&&(event.data.type==='CLEAR_STALE_CACHE'||event.data.type==='SYNC_APP_SHELL')){
  event.waitUntil(clearStalePageCaches());
 }
});

// Only open pages on this site. Anything else goes to the app's home page.
function safeUrl(raw){
 const home=new URL('./',self.registration.scope).href;
 try{const url=new URL(String(raw||'./'),home);return url.origin===self.location.origin?url.href:home;}
 catch(_){return home;}
}

self.addEventListener('push',event=>{
 let data={};try{data=event.data?event.data.json():{};}catch(_){if(event.data)data={body:event.data.text()};}
 if(!data||typeof data!=='object')data={};
 const title=String(data.title||'Recite Prayer Reminder').slice(0,120);
 const body=String(data.body||'Prayer time has arrived.').slice(0,300);
 const opts={body,icon:'/icon-192.png?v=2',badge:'/icon-192.png?v=2',tag:String(data.tag||('prayer-'+Date.now())).slice(0,120),renotify:false,data:{url:safeUrl(data.url),prayer:data.prayer||null}};

 // Let the device/browser use its normal notification sound, where supported.
 // Service workers cannot play page audio, and Web Notifications has no sound option.
 event.waitUntil(self.registration.showNotification(title,opts));
});

self.addEventListener('notificationclick',event=>{
 event.notification.close();
 const target=safeUrl(event.notification.data?.url);
 const home=safeUrl('./');
 event.waitUntil((async()=>{
  const list=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  const open=list.find(c=>c.url===target)||(target===home?list.find(c=>c.url.startsWith(home)):null);
  if(open)return open.focus();
  if(list[0]){
   try{const moved=await list[0].navigate(target);if(moved)return moved.focus();}catch(_){}
  }
  return self.clients.openWindow(target);
 })());
});

// The browser replaced or dropped the subscription: save a new one on the server.
// Prayer settings are sent again the next time the app opens.
self.addEventListener('pushsubscriptionchange',event=>{
 event.waitUntil((async()=>{
  const sub=event.newSubscription||await self.registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:VAPID_PUBLIC_KEY});
  const res=await fetch('/api/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscription:sub.toJSON()})});
  if(!res.ok)throw new Error('HTTP '+res.status);
 })().catch(err=>console.warn('[SW] subscription renewal failed:',err)));
});