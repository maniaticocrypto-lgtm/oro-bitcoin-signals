'use strict';
const PREFIX='oro-bitcoin-signals-';
const CACHE=PREFIX+'v4';
const FILES=['./','./index.html','./styles.css','./styles.css?v=4','./app.js','./app.js?v=4','./manifest.webmanifest','./icon.svg'];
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
