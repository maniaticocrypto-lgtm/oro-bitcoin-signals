'use strict';
const PREFIX='oro-bitcoin-signals-';
const CACHE=PREFIX+'v8';
const FILES=['./','./index.html','./styles.css','./styles.css?v=8','./app.js','./app.js?v=8','./extras.js','./extras.js?v=8','./manifest.webmanifest','./icon.svg'];
self.addEventListener('install',event=>event.waitUntil((async()=>{
  const cache=await caches.open(CACHE);
  await cache.addAll(FILES.map(path=>new Request(path,{cache:'reload'})));
  await self.skipWaiting();
})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  const keys=await caches.keys();
  await Promise.all(keys.filter(key=>key.startsWith(PREFIX)&&key!==CACHE).map(key=>caches.delete(key)));
  await self.clients.claim();
})()));
self.addEventListener('fetch',event=>{
  if(event.request.method!=='GET'||new URL(event.request.url).origin!==self.location.origin) return;
  const url=new URL(event.request.url);
  if(!url.pathname.startsWith(new URL(self.registration.scope).pathname)) return;
  // Network first for the shell, never cache market data. Fall back only offline.
  event.respondWith((async()=>{
    try {
      const response=await fetch(event.request,{cache:'no-cache'});
      if(response.ok) {
        const cache=await caches.open(CACHE);
        try {await cache.put(event.request,response.clone());}catch{}
      }
      return response;
    }catch(e) {
      const cache=await caches.open(CACHE);
      return await cache.match(event.request)||(event.request.mode==='navigate'&&await cache.match('./index.html'))||Response.error();
    }
  })());
});

// Native Web Push; no trading or polling in the service worker.
self.addEventListener('push',event=>event.waitUntil((async()=>{
  let m; try {m=event.data.json();} catch {m={title:'GOLD & BTC SIGNALS',body:'OPEN THE APP TO CHECK ALERTS.'};}
  if(!m||typeof m!=='object') return;
  if(m.expiresAt && Date.now()>m.expiresAt) {
    return self.registration.showNotification('GOLD & BTC SIGNALS',{body:'AN ALERT WAS DELAYED. OPEN THE APP FOR FRESH ANALYSIS.',tag:'obs-delayed',icon:'./icon.svg'});
  }
  await self.registration.showNotification(String(m.title||'GOLD & BTC SIGNALS').slice(0,120),{body:String(m.body||'OPEN THE APP').slice(0,800),tag:String(m.tag||'obs-alert').slice(0,150),icon:'./icon.svg',data:{asset:m.asset,tf:m.tf}});
})()));
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  const url=new URL('./',self.registration.scope), d=event.notification.data||{};
  if(['XAUUSD','BTCUSD'].includes(d.asset)&&['1m','5m','15m','30m','1h','4h','1d'].includes(d.tf)){url.searchParams.set('asset',d.asset);url.searchParams.set('tf',d.tf);}
  event.waitUntil((async()=>{
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    const client=windows.find(c=>c.url.startsWith(self.registration.scope));
    if(client){await client.navigate(url.href);return client.focus();}
    return self.clients.openWindow(url.href);
  })());
});
