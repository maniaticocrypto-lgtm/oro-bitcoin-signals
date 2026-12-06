'use strict';
// Header, calendar and optional notification UI. Independent of the V7 trading engine.
function setConnection(state) {
  const dot=document.getElementById('connection');
  const labels={connecting:'CONNECTING',fresh:'FRESH MARKET QUOTE',stale:'STALE OR UNVERIFIED QUOTE',error:'QUOTE UNAVAILABLE',closed:'MARKET CLOSED'};
  dot.dataset.state=state; dot.title=labels[state]+' · CLOUD HEALTH'; dot.setAttribute('aria-label',labels[state]+'; OPEN CLOUD HEALTH');
}
(function(){
  const el=id=>document.getElementById(id);
  const sessions=[['SYDNEY','Australia/Sydney',8,17],['ASIAN','Asia/Tokyo',9,18],['LONDON','Europe/London',8,17],['NEW YORK','America/New_York',8,17]];
  const formatters=sessions.map(([name,timeZone,start,end])=>({name,start,end,format:new Intl.DateTimeFormat('en-US',{timeZone,weekday:'short',hour:'numeric',hourCycle:'h23'})}));
  function sessionName(now,asset){
    const open=formatters.filter(({format,start,end})=>{
      const parts=Object.fromEntries(format.formatToParts(now).map(p=>[p.type,p.value]));
      return !['Sat','Sun'].includes(parts.weekday)&&+parts.hour>=start&&+parts.hour<end;
    }).map(x=>x.name);
    if(open.includes('LONDON')&&open.includes('NEW YORK'))return 'LONDON / NY';
    for(const name of ['NEW YORK','LONDON','ASIAN','SYDNEY'])if(open.includes(name))return name;
    return asset==='BTCUSD'?'CRYPTO 24/7':'OFF HOURS';
  }
  function refreshSession(){el('session-name').textContent=sessionName(new Date(),el('asset').value);}
  refreshSession();el('asset').addEventListener('change',refreshSession);setInterval(refreshSession,30000);

  // Public Biquote calendar: next three distinct upcoming high-impact US releases.
  const url='https://biquote.io/api/calendar/upcoming?countries=US&importance=high&limit=100';
  const newsRows=Array.from({length:3},(_,i)=>({name:el(`news-event-${i+1}`),count:el(`news-minutes-${i+1}`)}));
  const newsList=el('news-list'),newsStatus=el('news-status');
  let events=[],lastSuccess=0,calendarLoading=false,calendarError=false;
  function parseEvents(raw,now){
    if(!Array.isArray(raw))throw Error('INVALID CALENDAR');
    const valid=raw.filter(x=>x&&String(x.countryCode).toUpperCase()==='US'&&String(x.importance).toLowerCase()==='high'&&['indicator','event'].includes(x.type)&&x.actual==null&&typeof x.name==='string'&&x.name.trim()&&typeof x.time==='string'&&/(Z|[+-]\d\d:\d\d)$/i.test(x.time))
      .map(x=>({name:x.name.trim().slice(0,180),time:Date.parse(x.time)})).filter(x=>Number.isFinite(x.time)&&x.time>now).sort((a,b)=>a.time-b.time||a.name.localeCompare(b.name));
    const seen=new Set();
    return valid.filter(x=>{const key=JSON.stringify([x.time,x.name.toLowerCase()]);if(seen.has(key))return false;seen.add(key);return true;});
  }
  function setText(node,value){if(node.textContent!==value)node.textContent=value;}
  function paintNews(){
    const now=Date.now();
    const previousLength=events.length;
    events=events.filter(x=>x.time>now);
    const expired=events.length<previousLength;
    let message='',next=[];
    if(!lastSuccess)message=calendarError?'CALENDAR UNAVAILABLE':'LOADING CALENDAR...';
    else if(now-lastSuccess>180000)message='CALENDAR UNAVAILABLE';
    else {next=events.slice(0,3);if(!next.length)message='NO UPCOMING HIGH-IMPACT NEWS';}
    setText(newsStatus,message);newsStatus.hidden=!message;
    newsList.hidden=!next.length;
    newsRows.forEach((row,i)=>{
      const event=next[i];
      setText(row.name,event?event.name:'');
      setText(row.count,event?`${Math.ceil((event.time-now)/60000).toLocaleString('en-US')} MIN`:'');
      row.name.parentElement.hidden=!event;
      row.count.classList.toggle('news-imminent',!!event&&event.time-now<=900000);
    });
    // Rotate immediately from cached upcoming events and refresh once on expiry.
    if(expired&&!calendarLoading)loadNews();
  }
  async function loadNews(){
    if(calendarLoading)return;calendarLoading=true;
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12000);
    try{const res=await fetch(url,{cache:'no-store',credentials:'omit',signal:controller.signal});if(!res.ok)throw Error('CALENDAR ERROR');events=parseEvents(await res.json(),Date.now());lastSuccess=Date.now();calendarError=false;}
    catch{calendarError=true;}
    finally{clearTimeout(timer);paintNews();calendarLoading=false;}
  }
  window.obsNewsContext=()=>{const now=Date.now(),fresh=lastSuccess>0&&now-lastSuccess<=180000;return {fresh,imminent:fresh?events.filter(x=>x.time>now&&x.time-now<=900000):[]};};
  loadNews();setInterval(loadNews,60000);setInterval(paintNews,1000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){refreshSession();paintNews();loadNews();}});

  const STORAGE='obs-cloud-alerts-v1';
  const dialog=el('alerts-dialog'),status=el('alerts-status');
  const supported=()=>isSecureContext&&'Notification' in window&&'serviceWorker' in navigator;
  const pushSupported=()=>supported()&&'PushManager' in window;
  const message=x=>{status.textContent=x;};
  const saved=()=>{try{const c=JSON.parse(localStorage.getItem(STORAGE)||'null');return c&&typeof c.url==='string'&&typeof c.token==='string'?c:null;}catch{return null;}};
  function workerUrl(value){const u=new URL(value.trim());if(u.protocol!=='https:'||!u.hostname.endsWith('.workers.dev')||u.port||u.username||u.password||u.pathname!=='/'||u.search||u.hash)throw Error('ENTER YOUR HTTPS WORKERS.DEV URL ONLY.');return u.origin;}
  function bytes(base64){return Uint8Array.from(atob(base64.replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(base64.length/4)*4,'=')),c=>c.charCodeAt(0));}
  function token(){return Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,'0')).join('');}
  async function rpc(base,path,body,credential){
    const ctrl=new AbortController(),t=setTimeout(()=>ctrl.abort(),15000);
    try{
      const res=await fetch(workerUrl(base)+path,{method:body===undefined?'GET':'POST',headers:body===undefined?{}:{'Content-Type':'application/json','Authorization':`Bearer ${credential}`},body:body===undefined?undefined:JSON.stringify(body),cache:'no-store',credentials:'omit',redirect:'error',signal:ctrl.signal});
      let data;try{data=await res.json();}catch{throw Error(`WORKER HTTP ${res.status}`);}
      if(!res.ok)throw Error(String(data.error||`WORKER HTTP ${res.status}`));return data;
    }finally{clearTimeout(t);}
  }
  // Reuse the existing device credential without exposing it in URLs or logs.
  window.obsCloud=Object.freeze({configured:()=>!!window.obsOwnerRead?.configured()||!!saved(),notificationsEnabled:()=>!!saved()&&supported()&&Notification.permission==='granted',dashboard:async args=>{if(window.obsOwnerRead?.configured()){try{return await window.obsOwnerRead.dashboard(args);}catch(e){if(e.status!==401||!saved())throw e;}}const c=saved();if(!c)throw Error('UNLOCK OWNER ACCESS TO READ CLOUD SIGNALS.');return rpc(c.url,'/dashboard',args,c.token);}});
  async function permission(){if(!supported())throw Error('USE HTTPS AND A SUPPORTED BROWSER. ON IPHONE, ADD THE APP TO HOME SCREEN FIRST.');if(await Notification.requestPermission()!=='granted')throw Error('NOTIFICATION PERMISSION NOT GRANTED. CHECK DEVICE SETTINGS.');}
  async function ready(){const r=await navigator.serviceWorker.getRegistration('./');if(!r)throw Error('SERVICE WORKER NOT READY. REOPEN THE APP ON HTTPS.');return r.active?r:await Promise.race([navigator.serviceWorker.ready,new Promise((_,reject)=>setTimeout(()=>reject(Error('SERVICE WORKER NOT READY. REOPEN THE APP.')),10000))]);}
  async function updateBell(){const c=saved();el('alerts-open').dataset.enabled=String(!!c&&supported()&&Notification.permission==='granted');}
  let busy=false;
  function run(id,fn){el(id).addEventListener('click',async()=>{if(busy)return;busy=true;const buttons=['alerts-local','alerts-enable','alerts-test','alerts-disable'];buttons.forEach(x=>el(x).disabled=true);try{await fn();}catch(e){message(e?.message||'NOTIFICATION REQUEST FAILED.');}finally{busy=false;buttons.forEach(x=>el(x).disabled=false);updateBell();window.dispatchEvent(new Event('obs-cloud-settings'));}});}
  el('alerts-open').addEventListener('click',()=>{const c=saved();if(c)el('alerts-url').value=c.url;message(c?'CLOUD DEVICE REGISTERED. TEST CLOUD PUSH TO CONFIRM DELIVERY.':'NOTIFICATIONS ARE OFF UNTIL YOU OPT IN.');if(typeof dialog.showModal==='function')dialog.showModal();else dialog.setAttribute('open','');});
  run('alerts-local',async()=>{await permission();const r=await ready();await r.showNotification('ONYX AI TRADER',{body:'DEVICE NOTIFICATION TEST — NO TRADE SIGNAL.',icon:'./onyx-icon-192.png',tag:'obs-local-test'});message('DEVICE TEST REQUESTED. THIS DOES NOT TEST BACKGROUND CLOUD DELIVERY.');});
  run('alerts-enable',async()=>{
    if(!pushSupported())throw Error('WEB PUSH IS NOT SUPPORTED ON THIS DEVICE. TRY CHROME ON ANDROID OR THE INSTALLED HOME SCREEN APP ON IPHONE.');
    const base=workerUrl(el('alerts-url').value),key=el('alerts-key').value.trim(),existing=saved();
    if(existing)throw Error('CLOUD ALERTS ALREADY CONFIGURED. TEST OR DISABLE THEM FIRST.');
    if(!key)throw Error('ENTER YOUR PRIVATE PAIRING CODE.');
    await permission(); const reg=await ready(); const info=await rpc(base,'/public-key');
    const publicKey=bytes(info.publicKey);if(publicKey.length!==65||publicKey[0]!==4)throw Error('INVALID WORKER PUBLIC KEY.');
    const old=await reg.pushManager.getSubscription();if(old)await old.unsubscribe();
    const sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:publicKey});
    const secret=token();
    try{await rpc(base,'/subscribe',{subscription:sub.toJSON(),token:secret},key);try{localStorage.setItem(STORAGE,JSON.stringify({url:base,token:secret}));}catch{await rpc(base,'/unsubscribe',{},secret);throw Error('LOCAL STORAGE UNAVAILABLE. CLOUD REGISTRATION CANCELLED.');}}
    catch(e){await sub.unsubscribe();throw e;}
    el('alerts-key').value='';message('CLOUD ALERTS REGISTERED. TAP TEST CLOUD PUSH.');
  });
  run('alerts-test',async()=>{const c=saved();if(!c)throw Error('ENABLE CLOUD ALERTS FIRST.');await rpc(c.url,'/test',{},c.token);message('TEST ACCEPTED BY PUSH SERVICE. CHECK THE NOTIFICATION SHADE.');});
  run('alerts-disable',async()=>{const c=saved();let remoteOk=true;if(c){try{await rpc(c.url,'/unsubscribe',{},c.token);}catch{remoteOk=false;}}if(pushSupported()){const r=await ready();const sub=await r.pushManager.getSubscription();if(sub)await sub.unsubscribe();}if(remoteOk){localStorage.removeItem(STORAGE);message('CLOUD ALERTS DISABLED.');}else{message('DEVICE UNSUBSCRIBED. WORKER UNREACHABLE. TAP DISABLE AGAIN WHEN ONLINE TO REMOVE THE SERVER RECORD.');}el('alerts-key').value='';});
  const prefs=el('alert-preferences'),prefInputs=[...prefs.querySelectorAll('[data-pref]')],prefStatus=el('prefs-status');let prefGeneration=0;
  async function loadPrefs(){const c=saved(),id=++prefGeneration;prefs.disabled=true;prefStatus.textContent=c?'LOADING PREFERENCES...':'PAIR CLOUD ALERTS FIRST.';if(!c)return;try{const r=await rpc(c.url,'/preferences',{},c.token);if(id!==prefGeneration)return;for(const i of prefInputs)i.checked=!!r.preferences[i.dataset.pref];prefs.disabled=false;prefStatus.textContent='CHANGES APPLY AFTER SAVING.';}catch(e){if(id===prefGeneration)prefStatus.textContent='PREFERENCES UNAVAILABLE: '+e.message;}}
  el('alerts-open').addEventListener('click',loadPrefs);
  window.addEventListener('obs-cloud-settings',()=>{if(dialog.open)loadPrefs();});
  el('alerts-save-prefs').addEventListener('click',async()=>{const c=saved();if(!c||prefs.disabled)return;const id=++prefGeneration;prefs.disabled=true;prefStatus.textContent='SAVING...';try{const r=await rpc(c.url,'/preferences',{preferences:Object.fromEntries(prefInputs.map(i=>[i.dataset.pref,i.checked]))},c.token);if(id!==prefGeneration)return;for(const i of prefInputs)i.checked=!!r.preferences[i.dataset.pref];prefStatus.textContent='PREFERENCES SAVED.';}catch(e){if(id===prefGeneration)prefStatus.textContent='NOT SAVED: '+e.message;}finally{if(id===prefGeneration)prefs.disabled=false;}});
  updateBell();
})();
