'use strict';
(()=>{
 const $=id=>document.getElementById(id),base='https://gold-btc-signals-alerts.goldbtc-intelligence-4827.workers.dev';
 // Owner access is optional, persistent on this browser profile when explicitly requested.
 // Encrypt at rest with a non-extractable Web Crypto key in IndexedDB. This is NOT
 // isolation from malicious same-origin JavaScript or an unlocked/compromised device.
 // Do not put the bearer secret into localStorage, URLs, service-worker caches or logs.
 const SESSION_KEY='onyx.auto.owner.session.v1',validKey=k=>/^[a-f0-9]{64}$/.test(k||'');
 function forgetSession(){try{sessionStorage.removeItem(SESSION_KEY);}catch{}}
 function restoreSession(){try{const k=sessionStorage.getItem(SESSION_KEY);if(validKey(k))return k;forgetSession();}catch{}return '';}
 function saveSession(k){try{sessionStorage.setItem(SESSION_KEY,k);return sessionStorage.getItem(SESSION_KEY)===k;}catch{return false;}}
 const DEVICE_DB='onyx.private-control.v1',DEVICE_STORE='access',DEVICE_ID='owner',aad=new TextEncoder().encode('onyx-owner-v1');
 function openDevice(){return new Promise((resolve,reject)=>{
  const r=indexedDB.open(DEVICE_DB,1);let done=false;
  const timer=setTimeout(()=>{done=true;reject(Error('DEVICE STORAGE UNAVAILABLE'));},4000);
  r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains(DEVICE_STORE))r.result.createObjectStore(DEVICE_STORE);};
  r.onsuccess=()=>{clearTimeout(timer);if(done){r.result.close();return;}done=true;resolve(r.result);};
  r.onerror=r.onblocked=()=>{clearTimeout(timer);if(!done){done=true;reject(Error('DEVICE STORAGE UNAVAILABLE'));}};
 });}
 async function deviceOp(mode,operation){const db=await openDevice();try{return await new Promise((resolve,reject)=>{
  const tx=db.transaction(DEVICE_STORE,mode),req=operation(tx.objectStore(DEVICE_STORE));
  tx.oncomplete=()=>resolve(req.result);tx.onabort=tx.onerror=()=>reject(Error('DEVICE STORAGE FAILED'));
 });}finally{db.close();}}
 async function eraseDevice(){try{await deviceOp('readwrite',store=>store.delete(DEVICE_ID));return true;}catch{return false;}}
 async function restoreDevice(){const r=await deviceOp('readonly',store=>store.get(DEVICE_ID));if(!r)return '';try{
  const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:r.iv,additionalData:aad},r.key,r.cipher);
  const k=new TextDecoder().decode(plain);if(!validKey(k))throw Error('INVALID SAVED KEY');return k;
 }catch{if(!await eraseDevice())throw Error('SAVED ACCESS COULD NOT BE CLEARED');return '';}}
 async function saveDevice(k,e){try{
  const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']),iv=crypto.getRandomValues(new Uint8Array(12));
  const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},key,new TextEncoder().encode(k));
  if(e!==epoch||owner!==k)return false;
  await deviceOp('readwrite',store=>store.put({key,iv,cipher},DEVICE_ID));
  if(e!==epoch||owner!==k){await eraseDevice();return false;}
  return true;
 }catch{return false;}}
 // Only the non-sensitive selected tab is stored in localStorage.
 const VIEW_KEY='onyx.navigation.view.v1',views=new Set(['signals','positions','auto','history','settings']);
 // One history entry for Auto Trader, plus at most one for the current secondary tab.
 // This keeps Android Back predictable without trapping Back on the main screen.
 const NAV_KEY='onyx.tab.navigation.v1';
 function navEntry(state=window.history.state){const name=state?.[NAV_KEY];return views.has(name)?name:null;}
 function writeNav(name,push=false){try{
  const previous=window.history.state;
  const next={...(previous&&typeof previous==='object'?previous:{}),[NAV_KEY]:name};
  if(push)window.history.pushState(next,'');else window.history.replaceState(next,'');
  return true;
 }catch{return false;}}
 function rememberView(name){try{localStorage.setItem(VIEW_KEY,name);}catch{try{sessionStorage.setItem(VIEW_KEY,name);}catch{}}}
 function initialView(){
  const url=new URL(location.href);
  const alertLaunch=document.documentElement.dataset.onyxSignalLaunch==='true'||url.searchParams.get('onyxView')==='signals';
  delete document.documentElement.dataset.onyxSignalLaunch;
  if(url.searchParams.has('onyxView')){url.searchParams.delete('onyxView');try{window.history.replaceState(window.history.state,'',url.href);}catch{}}
  if(alertLaunch)return 'signals';
  const current=navEntry();if(current)return current;
  let saved;try{saved=localStorage.getItem(VIEW_KEY);}catch{try{saved=sessionStorage.getItem(VIEW_KEY);}catch{}}
  return views.has(saved)?saved:'signals';
 }
 let resetPending=null;
 let owner='',state=null,view='signals',busy=false,authBusy=true,remembered=false,saveFailed=false,epoch=0,lastSeen=0,pending=null,restoring=true,statusPending=false,resumePending=false;
 function unlockMessage(){if(remembered)return 'DEVICE REMEMBERED · PRIVATE CONTROL RESTORES WHEN YOU REOPEN ONYX. LOCK TO FORGET.';const saved=saveSession(owner);return (saveFailed?'DEVICE STORAGE UNAVAILABLE. ':'')+(saved?'PRIVATE CONTROL UNLOCKED FOR THIS SESSION ONLY.':'PRIVATE CONTROL UNLOCKED. REFRESH MAY REQUIRE THE KEY.');}
 function clearAuth(){const was=!!owner&&!!state;epoch++;forgetSession();owner='';remembered=false;saveFailed=false;state=null;lastSeen=0;pending=null;resumePending=false;journalAccount='';journalSignature='';if($('auto-confirm-dialog').open)$('auto-confirm-dialog').close();if($('reset-dialog').open)$('reset-dialog').close();resetPending=null;$('auto-key').value='';if(was)window.dispatchEvent(new Event('obs-owner-access'));}
 async function rejectOwner(){clearAuth();const cleared=await eraseDevice();write('auto-auth-status',cleared?'OWNER KEY REJECTED. SAVED ACCESS REMOVED. UNLOCK AGAIN IN SETTINGS.':'OWNER KEY REJECTED. COULD NOT CLEAR DEVICE STORAGE; CHECK BROWSER SITE DATA.');}
 // No secrets are sent between tabs. Locking also clears currently open copies of ONYX.
 let authChannel;try{authChannel=new BroadcastChannel('onyx-private-control-v1');authChannel.onmessage=e=>{if(e.data==='lock'){clearAuth();write('auto-auth-status','LOCKED FROM ANOTHER ONYX WINDOW. AUTO MODE MAY STILL BE RUNNING.');paint();}};}catch{}
 function broadcastLock(){try{authChannel?.postMessage('lock');}catch{}}
 const write=(id,value)=>$(id).textContent=String(value), money=(v,c)=>Number.isFinite(v)?v.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})+' '+c:'--';
 function color(id,v){$(id).classList.toggle('buy',v>0);$(id).classList.toggle('sell',v<0);}
 function renderView(name,startup=false){if(!views.has(name))return;view=name;rememberView(name);document.querySelectorAll('.v14-view').forEach(e=>e.hidden=e.id!=='view-'+name);document.querySelectorAll('.v14-nav button').forEach(e=>e.setAttribute('aria-pressed',String(e.dataset.view===name)));if(!startup){window.scrollTo(0,0);if(name!=='signals'&&owner)refresh();}window.dispatchEvent(new Event('onyx-view-change'));}
 let returningHome=false,queuedView=null;
 function select(name,startup=false){
  if(!views.has(name))return;
  if(returningHome){queuedView=name;return;}
  let current=navEntry();
  if(!current&&writeNav('auto'))current='auto';
  if(name==='auto'&&current&&current!=='auto'){
   // Consume the secondary entry instead of adding a new Auto Trader entry.
   returningHome=true;
   try{window.history.back();return;}catch{returningHome=false;}
  }
  if(name!=='auto'&&current&&current!==name)writeNav(name,current==='auto');
  renderView(name,startup);
 }
 window.addEventListener('popstate',event=>{
  const name=navEntry(event.state),queued=queuedView;returningHome=false;queuedView=null;
  if(!name)return; // Normal browser Back/Forward outside the ONYX tab stack.
  if(name!==view){
   // A navigation must never confirm a pending trade authorization or reset.
   pending=null;resetPending=null;
   document.querySelectorAll('dialog[open]').forEach(d=>d.close());
  }
  renderView(name);
  if(queued&&queued!==name)select(queued);
 });
 document.querySelectorAll('.v14-nav button').forEach(b=>b.addEventListener('click',()=>select(b.dataset.view)));
 async function rpc(path,data){if(!owner)throw Error('UNLOCK IN SETTINGS');const ctrl=new AbortController(),t=setTimeout(()=>ctrl.abort(),10000);try{const r=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+owner},body:JSON.stringify(data),cache:'no-store',redirect:'error',credentials:'omit',signal:ctrl.signal});let j;try{j=await r.json();}catch{const e=Error('INVALID CLOUD RESPONSE');e.status=r.status;throw e;}if(!r.ok||!j.ok){const e=Error(j.error||'REQUEST FAILED');e.status=r.status;throw e;}return j;}finally{clearTimeout(t);}}
 // Read-only cloud history is authorized independently of notification pairing.
 window.obsOwnerRead=Object.freeze({configured:()=>!!owner&&!!state,dashboard:args=>rpc('/dashboard',args)});
 const create=(tag,t,cls)=>{const e=document.createElement(tag);e.textContent=t;if(cls)e.className=cls;return e;};
 const tfNames=s=>[[1,'M5'],[2,'M15'],[4,'M30'],[8,'H1']].filter(([b])=>Number.isInteger(s?.tfMask)&&(s.tfMask&b)).map(([,t])=>t).join(' / ')||'--';
 const riskStandby=s=>s?.version==='17.0'&&s.assetPolicy==='gold-only-v1'&&s.brokerConnected===true&&s.ready===false&&s.reason==='COMBINED RISK LIMIT'&&s.riskOK===true&&s.tfMask>0&&s.riskCap>0&&s.equityRisk>=s.riskCap&&s.positions?.length>0&&s.positions.every(p=>p.riskOK&&p.sl>0&&p.tp>0);
 const modeAllows=s=>state?.engineMode!=='SHADOW'&&(state?.engineMode!=='QUANTITATIVE'||s?.mode!=='REAL'||s?.quantRealAllowed===true);
 const armable=s=>modeAllows(s)&&s?.version==='17.0'&&s.assetPolicy==='gold-only-v1'&&(s.ready===true||riskStandby(s));
 function positionRows(s){const box=$('auto-positions');box.replaceChildren();if(!s){box.append(create('p','NO FRESH BROKER SNAPSHOT.','muted'));return;}if(!s.positions.length){box.append(create('p','NO OPEN BOT POSITIONS.','muted'));return;}for(const p of s.positions){const row=create('div','','auto-row');row.append(create('strong',`${p.symbol} ${p.side}`),create('span',money(p.profit,s.currency),p.profit<0?'tag sell':'tag buy'));const dl=create('dl','');for(const [k,v] of [['TICKET',p.ticket],['LOTS',p.volume],['ENTRY',p.entry],['STOP LOSS',p.sl],['TAKE PROFIT',p.tp],['MT5 COMMENT',p.comment||'--'],['ENTRY-TO-SL RISK',p.riskOK?money(p.entryRisk,s.currency):'--'],['EQUITY-TO-SL RISK',p.riskOK?money(p.equityRisk,s.currency):'--'],['PROTECTION',p.sl>0&&p.tp>0?'SL + TP REPORTED':'CHECK MT5']]){const d=create('div','');d.append(create('dt',k),create('dd',v));dl.append(d);}row.append(dl);box.append(row);}}
 // Keep history preferences by stable account hash (not the transient EA session).
 let journalAccount='',journalPrefs={execution:0,events:0,filter:'ALL',executionOpen:true,eventsOpen:true},journalLimit=10,journalShown={execution:10,events:10};
 const journalExpanded=new Set();let journalSignature='';
 function loadJournal(){const key=state?.historyRef;if(!key||!/^([a-f0-9]{64})$/.test(key)||key===journalAccount)return; journalAccount=key;journalPrefs={execution:0,events:0,filter:'ALL',executionOpen:true,eventsOpen:true};journalShown={execution:10,events:10};journalLimit=10;journalExpanded.clear();journalSignature='';try{const p=JSON.parse(localStorage.getItem('onyx.journal.v1.'+key)||'{}');for(const k of ['execution','events'])if(Number.isFinite(p[k])&&p[k]>=0)journalPrefs[k]=p[k];if(['ALL','EXECUTED','SKIPPED','FAILED'].includes(p.filter))journalPrefs.filter=p.filter;for(const k of ['executionOpen','eventsOpen'])if(typeof p[k]==='boolean')journalPrefs[k]=p[k];}catch{}$('execution-filter').value=journalPrefs.filter;$('execution-panel').open=journalPrefs.executionOpen;$('events-panel').open=journalPrefs.eventsOpen;}
 function saveJournal(){if(journalAccount)try{localStorage.setItem('onyx.journal.v1.'+journalAccount,JSON.stringify(journalPrefs));}catch{}}
 const isPending=r=>['CLAIMED','UNCERTAIN'].includes(r.status);
 const claimTime=r=>Math.max(r.claimed||0,r.updated||0);
 function relevantEvent(e,i){return i===0&&((!state?.enabled&&e.kind==='SAFETY HALT')||(state?.enabled&&!state?.active&&['PAUSED','RECONNECTING','SAFETY HALT'].includes(e.kind)));}
 function journalEntry(kind,r,i){const execution=kind==='execution',key=execution?'c:'+r.signal_id:'e:'+r.occurred+':'+r.kind+':'+r.detail,row=create('details','','journal-entry'),sum=create('summary',''),label=create('span',''),title=execution?r.asset+' '+r.action+' · '+(r.strategy||'LEGACY TREND'):r.kind,status=execution?r.status:r.kind;row.open=journalExpanded.has(key);row.addEventListener('toggle',()=>{if(row.isConnected){if(row.open)journalExpanded.add(key);else journalExpanded.delete(key);}});label.append(create('strong',title),create('small',new Date(execution?r.claimed:r.occurred).toLocaleString()));const color=['SAFETY HALT','UNCERTAIN','PAUSED'].includes(status)?'sell':['EXECUTED','RECOVERED','ARMED'].includes(status)?'buy':'wait';sum.append(label,create('span',execution?status:(relevantEvent(r,i)?'ATTENTION':'+ DETAILS'),'tag '+color));row.append(sum,create('p',r.detail||(execution?'DISPATCH CLAIMED. NOT CONFIRMED AS A FILL.':'CONTROL EVENT')));if(execution)row.append(create('p',r.signal_id));return row;}
 function paintJournal(){loadJournal();const valid=!!owner&&!!state?.historyRef&&Date.now()-lastSeen<45000,claims=valid?(state.claims||[]):[],events=valid?(state.events||[]):[];const sig=JSON.stringify([valid,journalAccount,journalPrefs,journalShown,claims,events,state?.enabled,state?.active,state?.historyLimit]);if(sig===journalSignature)return;journalSignature=sig;
  for(const kind of ['execution','events']){const ex=kind==='execution',box=$(ex?'auto-history':'auto-events'),rows=ex?claims:events,cut=journalPrefs[kind];const visible=rows.filter((r,i)=>{if(ex){if(!isPending(r)&&claimTime(r)<=cut)return false;return journalPrefs.filter==='ALL'||(journalPrefs.filter==='EXECUTED'&&['EXECUTED','PARTIAL'].includes(r.status))||(journalPrefs.filter==='SKIPPED'&&r.status==='SKIPPED')||(journalPrefs.filter==='FAILED'&&isPending(r));}return r.occurred>cut||relevantEvent(r,i);});box.replaceChildren();if(!valid)box.append(create('p',owner?'WAITING FOR FRESH ACCOUNT HISTORY.':'UNLOCK AUTO TRADER IN SETTINGS.','muted'));else if(!visible.length)box.append(create('p','NO VISIBLE RECORDS.','muted'));else visible.slice(0,journalShown[kind]).forEach(r=>box.append(journalEntry(kind,r,rows.indexOf(r))));$('clear-'+kind).disabled=!valid||!rows.length;$('restore-'+kind).hidden=!valid||!cut;$('more-'+kind).hidden=!valid||!(visible.length>journalShown[kind]||rows.length>=(state.historyLimit||10)&&journalLimit<100);}
 }
 for(const kind of ['execution','events']){const panel=$(kind+'-panel');panel.addEventListener('toggle',()=>{if(!journalAccount)return;journalPrefs[kind+'Open']=panel.open;saveJournal();});$('clear-'+kind).addEventListener('click',()=>{if(!state?.historyRef||Date.now()-lastSeen>=45000)return;loadJournal();const rows=kind==='execution'?(state.claims||[]):(state.events||[]);journalPrefs[kind]=Math.max(journalPrefs[kind],...rows.map(r=>kind==='execution'?claimTime(r):r.occurred));saveJournal();journalShown[kind]=10;paintJournal();});$('restore-'+kind).addEventListener('click',()=>{journalPrefs[kind]=0;saveJournal();paintJournal();});$('more-'+kind).addEventListener('click',()=>{journalShown[kind]=Math.min(100,journalShown[kind]+10);const next=[10,25,50,100].find(n=>n>=journalShown[kind])||100;journalLimit=Math.max(journalLimit,next);paintJournal();refresh();});}
 $('execution-filter').addEventListener('change',()=>{journalPrefs.filter=$('execution-filter').value;saveJournal();journalShown.execution=10;paintJournal();});
 document.addEventListener('contextmenu',e=>{if(!(e.target instanceof Element)||!e.target.closest('input,textarea,select,[contenteditable="true"]'))e.preventDefault();});
 function paint(){
  const fresh=!!state&&Date.now()-lastSeen<45000,connected=!!(fresh&&state.connected),s=connected?state.snapshot:null,enabled=!!state?.enabled,active=!!(connected&&s?.ready&&state.active),power=$('auto-power');
  const syncing=restoring||!!(owner&&(resumePending||(!fresh&&(statusPending||authBusy))));
  const phase=syncing?'syncing':!owner?'locked':!fresh?'unknown':!connected||!s?.brokerConnected?(enabled?'standby':'offline'):active?'active':enabled?'standby':'off';
  const labels={syncing:'SYNCING',locked:'LOCKED',unknown:'UNKNOWN',offline:'OFFLINE',active:'ACTIVE',standby:'STANDBY',off:'OFF'};
  power.dataset.state=phase;write('auto-power-label',labels[phase]);
  write('auto-badge',syncing?'SYNCHRONIZING':!owner?'LOCKED':!fresh?'CLOUD UNKNOWN':connected?(s.brokerConnected?s.mode+' CONNECTED':'BROKER OFFLINE'):'MT5 OFFLINE');
  write('auto-ready',syncing?'SYNCHRONIZING WITH CLOUD':active?'SYSTEM READY':!owner?'UNLOCK PRIVATE CONTROL':!fresh?'CLOUD STATUS UNAVAILABLE':!connected||!s?.brokerConnected?'BROKER LINK RECONNECTING':s.version!=='17.0'?'UPDATE MT5 EA TO V17.0':enabled&&state.scannerHealthy===false?'CLOUD SCANNER OVERDUE':enabled&&s?.reason==='COMBINED RISK LIMIT'?'RISK STANDBY · NEW ENTRIES PAUSED':enabled&&s?.ready&&!s.goldReady?('STANDBY · '+(s.goldReason==='EXISTING ONYX SETUP'?'GOLD SETUP OCCUPIED':s.goldReason||'GOLD NOT READY')):!enabled&&riskStandby(s)?'RISK CAP REACHED · ARM INTO STANDBY':s?.reason?.startsWith('INVALID ')?s.reason:!enabled&&state.events?.[0]?.kind==='SAFETY HALT'?(armable(s)?'READY TO REAUTHORIZE · TAP POWER':'SAFETY HALT · '+state.events[0].detail):s?.reason||'OFF');
  $('auto-ready').dataset.active=String(active);$('auto-cloud-check').classList.toggle('ok',fresh);$('auto-ea-check').classList.toggle('ok',!!connected);$('auto-risk-check').classList.toggle('ok',!!s?.ready&&s.version==='17.0');$('auto-risk-check').classList.toggle('risk-standby',enabled&&s?.reason==='COMBINED RISK LIMIT');write('auto-risk-check',enabled&&s?.reason==='COMBINED RISK LIMIT'?'● EA STANDBY':'● EA READY');write('auto-server',s?.server||'--');write('auto-account',s?.account||'--');write('auto-broker',s?.broker||'--');write('auto-mode',s?.mode||'--');write('auto-settings-mode',s?.mode||'--');for(const k of ['balance','equity','today','floating']){write('auto-'+k,s?money(s[k],s.currency):'--');color('auto-'+k,s&&(k==='today'||k==='floating')?s[k]:0);}write('auto-count',s?s.positions.length:'--');write('auto-markets',s?'1/1':'--');write('auto-lot',s?s.lot:'--');write('auto-risk',s?s.risk+'%':'--');write('auto-daily',s?s.dailyLimit+'%':'--');write('auto-setups',s?s.maxSetups:'--');
  const mode=state?.engineMode||'';if($('quant-mode')){write('quant-mode','ENGINE '+(fresh?mode:'--'));if(fresh&&mode==='SHADOW')write('quant-mode-status','NON-EXECUTING RESEARCH MODE');else if(fresh&&s?.mode==='REAL'&&mode==='QUANTITATIVE'&&!s.quantRealAllowed)write('quant-mode-status','ENABLE REAL AUTO TRADING IN MT5 INPUTS FIRST');for(const b of $('quant-modes').querySelectorAll('button')){b.disabled=!owner||!fresh||!connected||!!state?.enabled||busy;b.setAttribute('aria-pressed',String(b.dataset.engine===mode));}const a=s?.accountExposure;write('account-exposure-info',fresh&&connected&&a?`ACCOUNT: ${a.positions} POS · ${a.pending} ORD · GOLD BUY ${a.goldBuyLots.toFixed(2)} / SELL ${a.goldSellLots.toFixed(2)} LOT · KNOWN STOP RISK ${money(a.stopRisk,s.currency)}${a.complete?' (EST.)':' (PARTIAL: '+a.unprotected+' NO SL / '+a.unknown+' UNKNOWN)'}`:'ACCOUNT EXPOSURE UNAVAILABLE');write('target-leg-info',fresh&&connected&&a?`ONYX OPEN TP1 ${a.ownTP1} · TP2 ${a.ownTP2} · FIXED BROKER PROTECTION`:'ONYX TP1 / TP2 —');}
  const riskFresh=!!(s?.version==='17.0'&&s.riskOK&&s.riskCap>0),riskUtil=riskFresh?100*s.equityRisk/s.riskCap:null;
  for(const [id,key] of [['risk-entry','entryRisk'],['risk-exposure','equityRisk'],['risk-limit','riskCap'],['risk-available','riskAvailable']])write(id,riskFresh?money(s[key],s.currency):'--');
  write('risk-utilization',riskFresh?riskUtil.toFixed(1)+'%':'--');$('risk-utilization').classList.toggle('sell',riskFresh&&riskUtil>=100);$('risk-exposure').classList.toggle('sell',riskFresh&&riskUtil>=100);
  write('risk-live-state',!riskFresh?'NO VERIFIED RISK DATA':riskUtil>=100?'CAP REACHED':'WITHIN CAP');
  if($('analysis-mt5'))write('analysis-mt5',!fresh?'MT5 STATUS · CLOUD STATUS UNAVAILABLE':!connected?'MT5 STATUS · HEARTBEAT OVERDUE / OFFLINE':`MT5 · ${s.brokerConnected?'CONNECTED':'BROKER OFFLINE'} · ${s.reason} · GOLD ${s.goldReason||'UNKNOWN'} · AUTO ${enabled?'REQUESTED':'OFF'} · ${new Date(s.received).toLocaleString()}`);
  write('auto-tfs',tfNames(s));write('settings-tfs',tfNames(s));
  write('settings-reserve',Number.isFinite(s?.costReserve)?s.costReserve+'%':'--');write('settings-deviation',Number.isFinite(s?.deviationPoints)?s.deviationPoints+' POINTS':'--');const badSetups=!!s&&(!Number.isInteger(s.maxSetups)||s.maxSetups!==1);$('auto-setups').classList.toggle('sell',badSetups);$('auto-setup-limit').classList.toggle('sell',badSetups);write('auto-setup-limit',badSetups?'INVALID · GOLD ONLY REQUIRES 1':'FIXED: 1 GOLD SETUP');write('auto-risk-sync',s?(badSetups||s.reason?.startsWith('INVALID ')?'INVALID INPUT':'READ ONLY'):'NO DATA');write('auto-risk-updated',s?(Number.isFinite(s.received)?'EA SNAPSHOT · '+new Date(s.received).toLocaleString():'CONNECTED EA SNAPSHOT · TIME UNAVAILABLE'):'WAITING FOR A FRESH EA SNAPSHOT.');updateConfirmation();write('positions-state',connected?'FRESH SNAPSHOT':'NO FRESH DATA');write('auto-gold-ready',s?(s.goldReason||(s.goldReady?'READY':'NOT READY')):'--');write('auto-scan-time',fresh?(state.lastScan?'LAST SUCCESSFUL SCAN · '+new Date(state.lastScan).toLocaleString():'LAST SUCCESSFUL SCAN · NOT AVAILABLE'):'CLOUD SCAN STATUS UNAVAILABLE');power.disabled=authBusy||busy||syncing||!owner||!fresh||!connected||(!enabled&&!armable(s));$('auto-stop').disabled=authBusy||busy||!owner;$('auto-unlock').disabled=authBusy||busy;$('auto-remember').disabled=authBusy||busy;$('auto-lock').disabled=authBusy;positionRows(s);paintJournal();paintReset(s,fresh,enabled);paintBroker(s,fresh);}
 let exporting=false,brokerPeriod=0;
 function paintBroker(s,fresh){
  const panel=$('broker-performance-panel');if(!panel)return;
  $('export-diagnostics').disabled=exporting||!owner||!fresh||!s?.brokerConnected;
  const root=$('broker-stat-metrics'),strategies=$('broker-strategies'),frames=$('broker-frames'),b=s?.brokerStats;
  const statsFresh=!!(fresh&&s?.brokerConnected&&b?.ok&&Math.abs(Date.now()/1000-b.asOf)<=180);
  const signature=JSON.stringify([b,s?.currency,brokerPeriod,'0',fresh,!!s?.brokerConnected,statsFresh]);
  if(panel.dataset.signature===signature)return;panel.dataset.signature=signature;root.replaceChildren();strategies.replaceChildren();frames.replaceChildren();
  if(!statsFresh){write('broker-stats-status',!fresh||!s?.brokerConnected?'NO FRESH PRIVATE BROKER HISTORY':b?.reason||'AWAITING FRESH MT5 HISTORY');return;}
  const period=Number(brokerPeriod),asset='0',rows=b.rows.filter(r=>r[0]===period&&(asset==='ALL'||r[1]===Number(asset))),sum=window.onyxBrokerStats.summarize(rows);
  write('broker-stats-status','BROKER SERVER '+b.brokerTime+' · '+b.excluded+' INCOMPLETE POSITIONS EXCLUDED');
  for(const [name,value] of [['CLOSED POSITIONS',sum.n],['NET REALIZED P/L',money(sum.net,s.currency)],['WINNING POSITIONS',sum.win],['LOSING POSITIONS',sum.loss],['BREAK-EVEN POSITIONS',sum.flat],['WIN RATE',sum.n?(100*sum.win/sum.n).toFixed(1)+'%':'--'],['PROFIT FACTOR',sum.pf===null?'--':sum.pf.toFixed(2)],['AVERAGE NET',sum.n?money(sum.net/sum.n,s.currency):'--'],['AVERAGE WIN',sum.win?money(sum.gain/sum.win,s.currency):'--'],['AVERAGE LOSS',sum.loss?money(-sum.lossMoney/sum.loss,s.currency):'--'],['PROFITABLE SL EXITS',sum.slwin],['OPEN POSITIONS (ALL)',b.open]]){
   const d=create('div',''),v=create('strong',value);if(name==='NET REALIZED P/L')v.className=sum.net<0?'sell':sum.net>0?'buy':'';d.append(create('small',name),v);root.append(d);
  }
  for(const [box,col,names] of [[strategies,2,['TREND','REVERSAL','PULLBACK','BREAKOUT','LIQUIDITY','RANGE','UNCLASSIFIED']],[frames,3,['M5','M15','M30','H1','UNCLASSIFIED']]])for(const [i,name] of names.entries()){
   const x=window.onyxBrokerStats.summarize(rows.filter(r=>r[col]===i)),row=create('div','','strategy-row');row.append(create('strong',name),create('small',x.n+' CLOSED · '+x.win+' W / '+x.loss+' L / '+x.flat+' BE'),create('small','NET '+money(x.net,s.currency)+' · PF '+(x.pf===null?'--':x.pf.toFixed(2)),x.net<0?'sell':x.net>0?'buy':''));box.append(row);
  }
 }
 const brokerPeriodButtons=[...$('broker-period').querySelectorAll('button[data-period]')];
 for(const b of brokerPeriodButtons)b.addEventListener('click',()=>{const next=Number(b.dataset.period);if(!Number.isInteger(next)||next<0||next>3)return;brokerPeriod=next;for(const button of brokerPeriodButtons)button.setAttribute('aria-pressed',String(button===b));const fresh=!!state&&Date.now()-lastSeen<45000;paintBroker(fresh&&state.connected?state.snapshot:null,fresh);});
 $('export-diagnostics')?.addEventListener('click',async()=>{
  if(exporting||!owner||!state?.connected)return;exporting=true;$('export-diagnostics').disabled=true;write('export-status','COLLECTING PRIVATE READ-ONLY REPORT...');const startEpoch=epoch,account=state.historyRef;
  try{
   const [a,d]=await Promise.all([rpc('/auto/status',{historyLimit:100}),rpc('/dashboard',{stats:true,historyLimit:100,diagnostics:true,diagnosticHistory:true})]);
   if(epoch!==startEpoch||!owner||!a.connected||a.historyRef!==account||state?.historyRef!==account)throw Error('ACCOUNT OR ACCESS CHANGED');
   const report=window.onyxBrokerStats.diagnostic(a,d),url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'})),link=document.createElement('a');link.href=url;link.download='ONYX-diagnostic-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json';document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),5000);write('export-status','REPORT CREATED · REVIEW PRIVATE TRADING DATA BEFORE SHARING.');
  }catch(e){write('export-status','EXPORT UNAVAILABLE · '+(e.message||'RETRY'));}finally{exporting=false;paint();}
 });
 function paintReset(s,fresh,enabled){
  const latched=!!s?.resetToken,req=fresh?state?.reset:null,waiting=req?.status==='PENDING';
  $('reset-panel').hidden=!latched&&(!req||enabled); 
  write('reset-detail',latched?(s.haltDetail||s.reason)+' · '+s.resetReason:'NO CURRENT LOCAL SAFETY LATCH.');
  write('reset-state',req?req.status+' · '+req.detail+(req.status==='RESET'?' · ACTIVATE SEPARATELY IF READY.':''):'');
  $('review-reset').disabled=!owner||!fresh||busy||authBusy||enabled||!latched||!s.resetAllowed||waiting;
  $('review-reset').hidden=!latched;
  if($('reset-dialog').open){const valid=resetPending&&fresh&&!enabled&&s?.resetAllowed&&state.accountRef===resetPending.accountRef&&s.resetToken===resetPending.resetToken&&epoch===resetPending.epoch&&!waiting;
    $('reset-yes').disabled=!valid||busy;write('reset-dialog-error',valid?'':'ACCOUNT, LATCH OR READINESS CHANGED. CANCEL AND REVIEW AGAIN.');}
 }
 $('review-reset').addEventListener('click',()=>{const s=state?.snapshot;if($('review-reset').disabled||!s)return;resetPending={accountRef:state.accountRef,resetToken:s.resetToken,epoch};write('reset-account',s.mode+' · '+s.account+' · '+s.server);$('reset-account').dataset.mode=s.mode;write('reset-confirm-detail',(s.haltDetail||s.reason)+' · '+s.resetReason);if(typeof $('reset-dialog').showModal==='function'){$('reset-dialog').showModal();paint();}else{resetPending=null;reportControl('UPDATED BROWSER REQUIRED FOR SECURE RESET.',true);}});
 $('reset-cancel').addEventListener('click',()=>{resetPending=null;$('reset-dialog').close();});
 $('reset-yes').addEventListener('click',async()=>{if($('reset-yes').disabled||!resetPending||busy)return;const q=resetPending;resetPending=null;$('reset-dialog').close();busy=true;paint();try{const next=await rpc('/auto/reset',{accountRef:q.accountRef,resetToken:q.resetToken});if(epoch===q.epoch){accept(next);reportControl('RESET REQUESTED · WAIT FOR EA CONFIRMATION. AUTO REMAINS OFF.');}}catch(err){if(epoch===q.epoch){if(err.status===401){await rejectOwner();broadcastLock();}reportControl('RESET NOT CONFIRMED: '+err.message,true);}}finally{busy=false;paint();flushResume();}});
 for(const button of $('quant-modes')?.querySelectorAll('button')||[])button.addEventListener('click',async()=>{if(!owner||busy||!state?.connected||state.enabled)return;const mode=button.dataset.engine;if(mode===state.engineMode)return;busy=true;paint();try{const next=await rpc('/auto/mode',{mode,accountRef:state.accountRef});accept(next);write('quant-mode-status','MODE SAVED · AUTO REMAINS OFF');}catch(e){write('quant-mode-status',e.message||'MODE CHANGE FAILED');}finally{busy=false;paint();}});
 function accept(next){if(next?.version!=='17.0'||next.assetPolicy!=='gold-only-v1'){state=null;lastSeen=0;paint();throw Error('V17.0 GOLD CLOUD UPDATE REQUIRED');}const previous=state;state=next;if(next.reset&&next.reset.status!==previous?.reset?.status){if(next.reset.status==='RESET')reportControl('RESET CONFIRMED · AUTO TRADER OFF. TAP POWER TO AUTHORIZE.');else if(['BLOCKED','EXPIRED'].includes(next.reset.status))reportControl('RESET '+next.reset.status+' · '+next.reset.detail,true);}if(!previous)window.dispatchEvent(new Event('obs-owner-access'));lastSeen=Date.now();paint();}
 async function refresh(){if(busy||!owner||document.hidden)return;resumePending=false;const e=epoch;busy=true;statusPending=true;paint();try{const next=await rpc('/auto/status',{historyLimit:view==='history'?journalLimit:10});if(e===epoch){accept(next);write('auto-auth-status',unlockMessage());}}catch(err){if(e===epoch){if(err.status===401){await rejectOwner();broadcastLock();}else{lastSeen=0;write('auto-auth-status','STATUS REQUEST FAILED: '+err.message+' · RETRY WHEN CONNECTED.');}}}finally{busy=false;statusPending=false;paint();flushResume();}}
 function flushResume(){if(resumePending&&owner&&!authBusy&&!busy&&!document.hidden){lastSeen=0;refresh();}}
 function resume(){if(document.hidden||!owner||authBusy)return;lastSeen=0;resumePending=true;paint();flushResume();}
 function reportControl(message,error=false){const e=$('auto-control-status');e.hidden=!message;e.dataset.error=String(error);e.textContent=message;}
 function selectedMarket(){return {market:'gold',gold:true};}
 function canEnable(m){return !!(owner&&state?.connected&&Date.now()-lastSeen<45000&&armable(state.snapshot)&&state.accountRef&&m.gold);}
 function fingerprint(){const s=state?.snapshot;return JSON.stringify([state?.accountRef,!!state?.enabled,state?.engineMode,s?.quantRealAllowed,s?.mode,s?.lot,s?.risk,s?.dailyLimit,s?.maxSetups,s?.tfMask,s?.costReserve,s?.deviationPoints,s?.reason]);}
 function updateConfirmation(){if(!pending)return;const valid=pending.epoch===epoch&&pending.fingerprint===fingerprint()&&canEnable(pending)&&selectedMarket().market===pending.market;const warning=$('auto-confirm-error');warning.hidden=valid;warning.dataset.error='true';warning.textContent=valid?'':'ACCOUNT, SETTINGS OR READINESS CHANGED. CANCEL AND REVIEW AGAIN.';$('auto-confirm-yes').disabled=busy||!valid;}
 function control(enabled){if(authBusy||busy||!owner)return;const m=selectedMarket();if(!enabled){sendControl(false,m,state?.accountRef||'');return;}if(!canEnable(m)){reportControl('EA NOT READY. CHECK MT5 AND REFRESH.',true);return;}if(state.enabled){reportControl('GOLD AUTO ALREADY REQUESTED.');return;}
  const s=state.snapshot;pending={...m,epoch,fingerprint:fingerprint(),ref:state.accountRef};const d=$('auto-confirm-dialog');write('auto-confirm-title','ACTIVATE GOLD AUTO');write('auto-confirm-mode',s.mode+' ACCOUNT · '+state.engineMode);$('auto-confirm-mode').dataset.mode=s.mode;write('auto-confirm-account',s.account+' · '+s.server);write('auto-confirm-markets','GOLD (XAUUSD)');write('auto-confirm-lot',s.lot);write('auto-confirm-risk',s.risk+'%');write('auto-confirm-daily',s.dailyLimit+'%');write('auto-confirm-setups',s.maxSetups);write('auto-confirm-tfs',tfNames(s));write('auto-confirm-yes','ACTIVATE');write('auto-confirm-note','SIX STRATEGY ENGINES; PROFITABILITY NOT VALIDATED. '+'ONE GOLD SETUP; UP TO TWO POSITIONS PER SIGNAL (TP1 + TP2). MT5 LIMITS APPLY; SIGNALS CONTINUE.'+(riskStandby(s)?' RISK CAP REACHED: ACTIVATION AUTHORIZES STANDBY ONLY. NEW SIGNALS CAN EXECUTE AFTER RISK RECOVERS.':''));write('auto-confirm-warning',s.mode==='REAL'?'REAL MONEY MAY BE LOST. RISK LIMITS ARE ESTIMATES, NOT GUARANTEES.':'DEMO ACCOUNT. RISK LIMITS ARE ESTIMATES, NOT GUARANTEES.');reportControl('');updateConfirmation();if(typeof d.showModal==='function'){if(!d.open)d.showModal();}else{pending=null;reportControl('THIS BROWSER DOES NOT SUPPORT THE SECURE ACTIVATION PANEL. USE AN UPDATED BROWSER.',true);}}
 const confirmDialog=$('auto-confirm-dialog');$('auto-confirm-cancel').addEventListener('click',()=>{pending=null;confirmDialog.close();});confirmDialog.addEventListener('cancel',()=>{pending=null;});confirmDialog.addEventListener('close',()=>{pending=null;});$('auto-confirm-yes').addEventListener('click',()=>{if(!pending||busy)return;updateConfirmation();if($('auto-confirm-yes').disabled)return;const m=pending;pending=null;confirmDialog.close();sendControl(true,m,m.ref);});
 async function sendControl(enabled,m,ref){if(authBusy||busy||!owner)return;if(enabled&&(!canEnable(m)||state.accountRef!==ref)){reportControl('ACTIVATION NOT SENT. ACCOUNT OR READINESS CHANGED.',true);return;}busy=true;reportControl(enabled?'SENDING AUTO AUTHORIZATION…':'STOP REQUEST IN PROGRESS…');paint();const e=epoch;try{const next=await rpc('/auto/control',{enabled,gold:true,version:'17.0',assetPolicy:'gold-only-v1',engineMode:state?.engineMode,accountRef:ref});if(e===epoch){accept(next);write('auto-auth-status','CONTROL SAVED.');reportControl(enabled?'AUTO REQUEST SAVED · CHECK ACTIVE STATUS.':'NEW AUTO ENTRIES DISABLED. IN-FLIGHT ORDERS MAY STILL COMPLETE.');}}catch(err){if(e===epoch){if(err.status===401){await rejectOwner();broadcastLock();}else lastSeen=0;reportControl('CONTROL NOT CONFIRMED: '+err.message+'. CHECK MT5 BEFORE ASSUMING EXECUTION STOPPED.',true);}}finally{busy=false;paint();flushResume();}}
 $('auto-power').addEventListener('click',()=>control(!state?.enabled));$('auto-stop').addEventListener('click',()=>control(false));
 $('auto-unlock').addEventListener('click',async()=>{
  if(authBusy||busy)return;const k=$('auto-key').value.trim(),keep=$('auto-remember').checked;$('auto-key').value='';
  if(!validKey(k)){write('auto-auth-status','ENTER THE 64-CHARACTER PRIVATE OWNER KEY.');return;}
  authBusy=true;clearAuth();const e=epoch;paint();write('auto-auth-status','VERIFYING PRIVATE ACCESS…');
  try{
   const cleared=await eraseDevice();if(e!==epoch)return;
   if(!cleared&&!keep){write('auto-auth-status','COULD NOT REMOVE PREVIOUS DEVICE ACCESS. RETRY OR USE BROWSER SITE DATA SETTINGS.');return;}
   owner=k;await refresh();if(e!==epoch)return;
   if(!state){forgetSession();owner='';return;}
   if(keep){remembered=await saveDevice(k,e);if(e!==epoch)return;saveFailed=!remembered;if(remembered)forgetSession();}
   write('auto-auth-status',unlockMessage());select('auto');
  }finally{authBusy=false;paint();}
 });
 $('auto-lock').addEventListener('click',async()=>{
  if(authBusy)return;authBusy=true;clearAuth();paint();broadcastLock();
  const cleared=await eraseDevice();authBusy=false;paint();
  write('auto-auth-status',cleared?'LOCKED · SAVED ACCESS REMOVED. AUTO MODE MAY STILL BE RUNNING.':'LOCKED IN THIS WINDOW. COULD NOT ERASE SAVED ACCESS; RETRY LOCK OR USE BROWSER SITE DATA SETTINGS.');
 });
 document.addEventListener('visibilitychange',resume);
 window.addEventListener('pageshow',event=>{if(event.persisted)resume();});
 setInterval(()=>{if(owner&&!authBusy&&!document.hidden&&(view!=='signals'||!lastSeen))refresh();paint();},10000);
 select(initialView(),true);paint();
 (async()=>{const e=epoch;write('auto-auth-status','CHECKING SAVED DEVICE ACCESS…');try{
  const saved=await restoreDevice();if(e!==epoch)return;
  owner=saved||restoreSession();remembered=!!saved;if(remembered)forgetSession();
  if(owner){write('auto-auth-status','RESTORING PRIVATE CONTROL · VERIFYING CLOUD STATUS.');await refresh();}
  else write('auto-auth-status','ENTER YOUR OWNER KEY ONCE AND REMEMBER THIS DEVICE. LOCK TO FORGET SAVED ACCESS.');
 }catch{if(e===epoch){owner=restoreSession();saveFailed=true;if(owner)await refresh();else write('auto-auth-status','DEVICE STORAGE UNAVAILABLE. ENTER THE OWNER KEY TO UNLOCK.');}}
 finally{restoring=false;authBusy=false;paint();flushResume();}})();
})();
