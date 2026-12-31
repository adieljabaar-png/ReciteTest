// Bump version whenever index.html, salaah.html, read.html, or manifest.json changes so browsers auto-update on open.
const SW_VERSION='2026-12-31-v11';

// Public key only (safe to publish). It must match VAPID_PUBLIC_KEY in index.html and in Vercel.
const VAPID_PUBLIC_KEY='BHpU2OJZjHoYab_-F8I369UTsJjx9ArleSiggsdQ2dcch4mTQFQLTEvanyto6J5f8xFh-tshGyGsJNiDj9xy1aE';

// User download caches to preserve (never delete offline audio or user data).
// Prayer settings, History tab, bookmarks, and downloaded Quran/Tafseer text live in
// localStorage / IndexedDB, which Cache API cleanup never touches.
const PRESERVED_CACHES=['qc-audio'];

// Dedicated versioned app-shell cache. Old shell caches are only deleted AFTER the
// current shell cache is confirmed to contain a valid main app shell (last-known-good).
const SHELL_CACHE_PREFIX='recite-shell-';
const SHELL_CACHE=SHELL_CACHE_PREFIX+SW_VERSION;

// HTML pages tracked as part of the core app shell (cached and watched for updates).
const CORE_HTML_PAGES=[
 './index.html',
 './salaah.html',
 './read.html'
];

// Core app shell files required for full offline launch.
const CORE_SHELL_URLS=[
 './',
 ...CORE_HTML_PAGES,
 '/manifest.json?v=3',
 '/icon-192.png?v=2',
 '/icon-512.png?v=2',
 '/fonts/OptimisticAI_VF_Optimized.woff2',
 '/fonts/OptimisticMono_W_TextRegular.woff2',
 './assets/font-1-b3b8d6cf.woff2',
 './assets/img-1-4b80f534.png',
 './assets/img-2-807f1577.png',
 './assets/img-3-e8f9916a.png',
 './assets/img-4-d31dab19.png',
 './assets/img-5-3d662d8c.png',
 './assets/img-6-30d56e2c.png',
 './assets/img-7-fc52d277.png',
 './assets/img-8-8a9fee69.png'
];

// Optional media & helper scripts cached opportunistically (missing files won't break install).
const OPTIONAL_SHELL_URLS=[
 '/athaan.mp3',
 '/my-analytics/script.js'
];

const NAV_TIMEOUT_MS=4000;
const MANIFEST_TIMEOUT_MS=3500;

function isPreservedCache(name){
 return PRESERVED_CACHES.some(prefix=>name===prefix||name.startsWith(prefix+'-'));
}

function resolveScopeUrl(raw){
 return new URL(raw,self.registration.scope).href;
}

function isMainAppPath(url){
 const scopePath=new URL('./',self.registration.scope).pathname;
 return url.pathname===scopePath||url.pathname===scopePath+'index.html'||url.pathname==='/'||url.pathname==='/index.html';
}

function isManifestRequest(req,url){
 return req.destination==='manifest'||url.pathname.endsWith('manifest.json');
}

function isPageNavigation(req,url){
 if(url.pathname.startsWith('/api/'))return false;
 return req.mode==='navigate'||(req.headers.get('accept')||'').includes('text/html')||url.pathname==='/'||url.pathname.endsWith('.html');
}

function isShellAsset(req,url){
 if(url.pathname.startsWith('/api/'))return false;
 if(url.pathname.startsWith('/assets/')||url.pathname.startsWith('/fonts/'))return true;
 return /\.(?:css|js|mjs|png|jpg|jpeg|webp|svg|ico|woff2?|ttf|mp3|json)$/i.test(url.pathname);
}

async function fetchWithTimeout(input,options,timeoutMs){
 if(typeof AbortController==='undefined'||!timeoutMs){
  return fetch(input,options);
 }
 const controller=new AbortController();
 const timer=setTimeout(()=>controller.abort(),timeoutMs);
 try{
  return await fetch(input,{...options,signal:controller.signal});
 }finally{
  clearTimeout(timer);
 }
}

async function hasUsableShell(cacheName){
 if(!('caches' in self))return false;
 try{
  const cache=await caches.open(cacheName);
  const hit=await cache.match(resolveScopeUrl('./index.html'),{ignoreSearch:true})
   ||await cache.match(resolveScopeUrl('./'),{ignoreSearch:true});
  return Boolean(hit);
 }catch(_){
  return false;
 }
}

async function clearStalePageCaches(){
 if(!('caches' in self))return;
 const currentReady=await hasUsableShell(SHELL_CACHE);
 const keys=await caches.keys();
 await Promise.all(keys.map(key=>{
  if(isPreservedCache(key)||key===SHELL_CACHE)return Promise.resolve(false);
  // Keep previous shell caches until the current shell is safely populated.
  if(key.startsWith(SHELL_CACHE_PREFIX)&&!currentReady)return Promise.resolve(false);
  return caches.delete(key);
 }));
}

async function putAsset(cache,rawUrl){
 const fullUrl=resolveScopeUrl(rawUrl);
 const res=await fetch(fullUrl,{cache:'reload',credentials:'same-origin'});
 if(!res.ok)throw new Error('HTTP '+res.status+' for '+rawUrl);
 await cache.put(fullUrl,res.clone());
 return res;
}

async function cacheAppShell({notifyOnChange=false}={}){
 if(!('caches' in self))return false;
 const cache=await caches.open(SHELL_CACHE);

 // Snapshot previous HTML bodies so we announce updates when index.html, salaah.html, or read.html changes.
 const prevHtmlByPage=new Map();
 if(notifyOnChange){
  await Promise.all(CORE_HTML_PAGES.map(async rawPage=>{
   try{
    const prevRes=await cache.match(resolveScopeUrl(rawPage),{ignoreSearch:true});
    if(prevRes)prevHtmlByPage.set(rawPage,await prevRes.text());
   }catch(_){}
  }));
 }

 // Fetch & store core and optional shell assets independently so one failure never aborts caching.
 const allUrls=[...CORE_SHELL_URLS,...OPTIONAL_SHELL_URLS];
 const nextHtmlByPage=new Map();
 const results=await Promise.allSettled(allUrls.map(async rawUrl=>{
  const res=await putAsset(cache,rawUrl);
  if(CORE_HTML_PAGES.includes(rawUrl)){
   try{nextHtmlByPage.set(rawUrl,await res.clone().text());}catch(_){}
  }
  if(rawUrl==='./index.html'){
   // Alias root path so navigating to './' or '/' always hits the latest index.html.
   await cache.put(resolveScopeUrl('./'),res.clone());
  }
  return rawUrl;
 }));

 const ok=results.some(r=>r.status==='fulfilled'&&(r.value==='./index.html'||r.value==='./'));
 if(ok){
  await clearStalePageCaches();
  if(notifyOnChange){
   const anyPageChanged=CORE_HTML_PAGES.some(rawPage=>{
    const prevHtml=prevHtmlByPage.get(rawPage);
    const nextHtml=nextHtmlByPage.get(rawPage);
    return prevHtml!==undefined&&nextHtml!==undefined&&nextHtml!==prevHtml;
   });
   if(anyPageChanged){
    const clients=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    for(const client of clients){
     client.postMessage({type:'APP_UPDATE_AVAILABLE',version:SW_VERSION});
    }
   }
  }
 }
 return ok;
}

// Look up a cached response across the active shell cache first, then any older
// recite-shell-* cache as a last-known-good fallback.
async function matchFromShellCaches(req,url,{fallbackToHome=false}={}){
 if(!('caches' in self))return null;
 const keys=await caches.keys();
 const orderedKeys=[
  SHELL_CACHE,
  ...keys.filter(k=>k!==SHELL_CACHE&&k.startsWith(SHELL_CACHE_PREFIX)).sort().reverse()
 ];
 const homeUrl=resolveScopeUrl('./');
 const indexUrl=resolveScopeUrl('./index.html');
 for(const key of orderedKeys){
  if(!keys.includes(key))continue;
  const cache=await caches.open(key);
  let hit=await cache.match(req);
  if(!hit)hit=await cache.match(url.href,{ignoreSearch:true});
  if(!hit)hit=await cache.match(url.origin+url.pathname,{ignoreSearch:true});
  if(!hit&&fallbackToHome){
   hit=await cache.match(indexUrl,{ignoreSearch:true})||await cache.match(homeUrl,{ignoreSearch:true});
  }
  if(hit)return hit;
 }
 return null;
}

async function handleNavigationRequest(req,url){
 const isOffline=typeof self.navigator!=='undefined'&&self.navigator.onLine===false;
 if(isOffline){
  const cached=await matchFromShellCaches(req,url,{fallbackToHome:true});
  if(cached)return cached;
 }
 try{
  const res=await fetchWithTimeout(req.url,{cache:'no-store',credentials:'same-origin'},NAV_TIMEOUT_MS);
  if(res&&res.ok){
   const cache=await caches.open(SHELL_CACHE);
   const isGhatamInvite=url.searchParams.has('ghatam')||url.searchParams.has('code');
   if(!isGhatamInvite){
    await cache.put(req,res.clone());
   }
   if(url.search){
    await cache.put(url.origin+url.pathname,res.clone());
   }
   if(isMainAppPath(url)){
    await cache.put(resolveScopeUrl('./'),res.clone());
    await cache.put(resolveScopeUrl('./index.html'),res.clone());
   }
   return res;
  }
  const fallback=await matchFromShellCaches(req,url,{fallbackToHome:true});
  return fallback||res;
 }catch(_){
  const fallback=await matchFromShellCaches(req,url,{fallbackToHome:true});
  if(fallback)return fallback;
  return new Response('Offline — app shell is not cached yet. Connect to the internet once to save it.',{
   status:503,
   statusText:'Service Unavailable',
   headers:{'Content-Type':'text/plain; charset=utf-8'}
  });
 }
}

async function handleManifestRequest(req,url){
 const isOffline=typeof self.navigator!=='undefined'&&self.navigator.onLine===false;
 if(isOffline){
  const cached=await matchFromShellCaches(req,url);
  if(cached)return cached;
 }
 try{
  const res=await fetchWithTimeout(req.url,{cache:'no-store',credentials:'same-origin'},MANIFEST_TIMEOUT_MS);
  if(res&&res.ok){
   const cache=await caches.open(SHELL_CACHE);
   await cache.put(req,res.clone());
   return res;
  }
  const fallback=await matchFromShellCaches(req,url);
  return fallback||res;
 }catch(_){
  const fallback=await matchFromShellCaches(req,url);
  if(fallback)return fallback;
  throw _;
 }
}

async function handleStaticAssetRequest(req,url,event){
 const cached=await matchFromShellCaches(req,url);
 const isOffline=typeof self.navigator!=='undefined'&&self.navigator.onLine===false;
 if(cached){
  if(!isOffline){
   // Refresh the cached asset in the background when online.
   event.waitUntil((async()=>{
    try{
     const res=await fetch(req.url,{cache:'no-cache',credentials:'same-origin'});
     if(res&&res.ok){
      const cache=await caches.open(SHELL_CACHE);
      await cache.put(req,res);
     }
    }catch(_){}
   })());
  }
  return cached;
 }
 try{
  const res=await fetch(req);
  if(res&&res.ok){
   const cache=await caches.open(SHELL_CACHE);
   await cache.put(req,res.clone());
  }
  return res;
 }catch(_){
  return new Response('',{status:504,statusText:'Offline'});
 }
}

// Precache the entire app shell on install and activate immediately.
self.addEventListener('install',event=>{
 event.waitUntil((async()=>{
  await cacheAppShell({notifyOnChange:false});
  await self.skipWaiting();
 })());
});

self.addEventListener('activate',event=>{
 event.waitUntil((async()=>{
  await clearStalePageCaches();
  await self.clients.claim();
 })());
});

// Serve fresh HTML/manifest when online (updating the saved shell), and automatically
// launch from the last saved app shell whenever offline or on network failure.
self.addEventListener('fetch',event=>{
 const req=event.request;
 if(req.method!=='GET')return;
 const url=new URL(req.url);
 if(url.origin!==self.location.origin)return;
 if(url.pathname.startsWith('/api/'))return;

 if(isPageNavigation(req,url)){
  event.respondWith(handleNavigationRequest(req,url));
  return;
 }
 if(isManifestRequest(req,url)){
  event.respondWith(handleManifestRequest(req,url));
  return;
 }
 if(isShellAsset(req,url)){
  event.respondWith(handleStaticAssetRequest(req,url,event));
 }
});

// Allow the page to trigger shell sync, safe stale cleanup, heartbeats, or immediate activation.
self.addEventListener('message',event=>{
 const type=event.data&&event.data.type;
 if(!type)return;
 if(type==='SYNC_APP_SHELL'){
  event.waitUntil(cacheAppShell({notifyOnChange:true}));
 }else if(type==='CLEAR_STALE_CACHE'){
  event.waitUntil(clearStalePageCaches());
 }else if(type==='SKIP_WAITING'){
  self.skipWaiting();
 }else if(type==='HEARTBEAT'){
  // Acknowledged; no cache mutation needed.
 }
});

// Refresh the cached shell silently when background sync fires online.
self.addEventListener('sync',event=>{
 if(event.tag==='qc-heartbeat'){
  event.waitUntil(cacheAppShell({notifyOnChange:true}));
 }
});

self.addEventListener('periodicsync',event=>{
 if(event.tag==='qc-prayer-check'){
  event.waitUntil(cacheAppShell({notifyOnChange:true}));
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