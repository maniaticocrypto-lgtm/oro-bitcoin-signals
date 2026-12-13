'use strict';
const PREFIX='oro-bitcoin-signals-';
const CACHE=PREFIX+'v17.0-quantitative-ui2';
const FILES=['./','./index.html','./styles.css','./styles.css?v=17.0-quantitative','./broker-performance.js','./broker-performance.js?v=17.0-quantitative','./auto.js','./auto.js?v=17.0-quantitative-ui2','./app.js','./app.js?v=17.0-quantitative','./extras.js','./extras.js?v=17.0-quantitative','./intelligence.js','./intelligence.js?v=17.0-quantitative','./manifest.webmanifest','./icon.svg','./onyx-launcher-icon-192-v14.png','./onyx-launcher-icon-512-v14.png','./onyx-launcher-icon-maskable-512-v14.png','./onyx-launcher-touch-180-v14.png'];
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
  let m; try {m=event.data.json();} catch {m={title:'ONYX AI TRADER',body:'OPEN THE APP TO CHECK ALERTS.'};}
  if(!m||typeof m!=='object'||(m.asset&&m.asset!=='XAUUSD')) return;
  const data={asset:m.asset,tf:m.tf,expiresAt:m.expiresAt,signalId:m.signalId,outcomeAlert:m.outcomeAlert===true};
  if(m.expiresAt && Date.now()>m.expiresAt) {
    return self.registration.showNotification('ONYX AI TRADER',{body:'AN ALERT WAS DELAYED. OPEN THE APP FOR FRESH ANALYSIS.',tag:'obs-delayed',icon:'./onyx-launcher-icon-192-v14.png',data});
  }
  await self.registration.showNotification(String(m.title||'ONYX AI TRADER').slice(0,120),{body:String(m.body||'OPEN THE APP').slice(0,800),tag:String(m.tag||'obs-alert').slice(0,150),icon:'./onyx-launcher-icon-192-v14.png',data});
})()));
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  const url=new URL('./',self.registration.scope), d=event.notification.data||{};
  url.searchParams.set('onyxView','signals'); // A deliberate notification tap overrides the remembered tab once.
  if(['XAUUSD'].includes(d.asset)){
    url.searchParams.set('asset',d.asset);
    if(!d.outcomeAlert&&['5m','15m','30m','1h'].includes(d.tf)){
      url.searchParams.set('tf',d.tf);
      // V11 already includes the asset, timeframe, direction and candle in its alert tag.
      const match=/^obs-(XAUUSD)-(5m|15m|30m|1h)-(BUY|SELL)-(\d{1,16})$/.exec(event.notification.tag||'');
      if(match&&match[1]===d.asset&&match[2]===d.tf){url.searchParams.set('action',match[3]);url.searchParams.set('candle',match[4]);}
      if(typeof d.signalId==='string'&&/^(XAUUSD)\|(5m|15m|30m|1h)\|\d{1,16}\|(BUY|SELL)$/.test(d.signalId)&&d.signalId.startsWith(d.asset+'|'+d.tf+'|'))url.searchParams.set('sid',d.signalId);
      if(Number.isSafeInteger(d.expiresAt)&&d.expiresAt>0)url.searchParams.set('expires',String(d.expiresAt));
    }
  }
  event.waitUntil((async()=>{
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    const client=windows.find(c=>c.url.startsWith(self.registration.scope));
    if(client){
      try{const navigated=await client.navigate(url.href);if(navigated)return await navigated.focus();}catch{}
    }
    return self.clients.openWindow(url.href);
  })());
});
