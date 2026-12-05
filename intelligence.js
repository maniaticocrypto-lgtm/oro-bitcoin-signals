'use strict';
(function(){
// V12: validity, sampled hypothetical outcomes, and calendar helpers.
// No strategy votes, sizing, or trade execution are changed.
const TRACK_RULES=Object.freeze({maxEntryDriftR:.25,maxSampleAge:90000,maxGap:150000,observeBars:4,newsLead:15*60000,newsCacheAge:6*60000});
const OPEN_OUTCOMES=new Set(['IN_PROGRESS','TP1_HIT']);
const positive=x=>Number.isFinite(x)&&x>0;
const recordId=(asset,tf,candle,action)=>`${asset}|${tf}|${candle}|${action}`;
const validId=x=>typeof x==='string'&&/^(XAUUSD|BTCUSD)\|(5m|15m|30m|1h)\|\d{1,16}\|(BUY|SELL)$/.test(x);
function validQuote(q,now){return !!q?.fresh&&Number.isFinite(q.validUntil)&&now<q.validUntil&&positive(q.bid)&&positive(q.ask)&&q.ask>=q.bid&&Number.isFinite(q.time)&&q.time<=now+30000;}
const recentSample=(q,now)=>validQuote(q,now)&&Math.max(now-q.time,Number.isFinite(q.age)?q.age:0)<=TRACK_RULES.maxSampleAge;
function entryValidity(s,q,now){
 if(!['ACTIVE','UNVERIFIED'].includes(s.entry_state))return {state:s.entry_state,reason:'ORIGINAL SETUP IS NO LONGER ACTIONABLE.'};
 if(now>=s.entry_expires)return {state:'EXPIRED',reason:'ORIGINAL ENTRY WINDOW EXPIRED.'};
 if(!recentSample(q,now))return {state:'UNVERIFIED',reason:'FRESH BID/ASK REQUIRED (90 SECOND VALIDITY LIMIT).'};
 const d=s.action==='BUY'?1:-1,exit=d===1?q.bid:q.ask,entry=d===1?q.ask:q.bid;
 if(d*(exit-s.sl)<=0)return {state:'INVALIDATED',reason:'PRICE HAS REACHED THE ORIGINAL STOP.'};
 if(d*(exit-s.tp1)>=0)return {state:'TARGET_REACHED',reason:'PRICE HAS ALREADY REACHED THE FIRST TARGET.'};
 const risk=d*(entry-s.sl)+(s.extra_cost||0),baseRisk=d*(s.entry-s.sl)+(s.extra_cost||0);
 const reward1=d*(s.tp1-entry)-(s.extra_cost||0),reward2=d*(s.tp2-entry)-(s.extra_cost||0);
 const ratios=risk>0?[reward1/risk,reward2/risk]:null;
 if(!(baseRisk>0)||!ratios||Math.abs(entry-s.entry)>TRACK_RULES.maxEntryDriftR*baseRisk+1e-8||ratios[0]<1.5-1e-9||ratios[1]<2.5-1e-9)return {state:'PRICE_MOVED',reason:'LIVE ENTRY MOVED TOO FAR OR ORIGINAL TARGETS NO LONGER MEET MINIMUM REWARD/RISK.',ratios};
 return {state:'ACTIVE',reason:'ORIGINAL ENTRY AND TARGETS REMAIN VALID.',ratios};
}

window.obsIntelligence=Object.freeze({TRACK_RULES,recordId,validId,entryValidity,validQuote});
})();

// Cloud history and health are read-only, authenticated by the existing paired device.
(function(){
 const el=id=>document.getElementById(id),text=(id,value)=>{el(id).textContent=value;};
 const tfLabel={'5m':'M5','15m':'M15','30m':'M30','1h':'H1'},period={'5m':300000,'15m':900000,'30m':1800000,'1h':3600000};
 let data=null,received=0,error='',inflight=null,statsAt=0,generation=0;
 const time=x=>Number.isFinite(x)&&x>0?new Date(x).toLocaleString('en-US',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}):'NEVER';
 const fresh=()=>!!data&&Date.now()-received<150000&&!error&&window.obsCloud.configured();
 const percent=(n,d)=>d?`${(100*n/d).toFixed(1)}%`:'--';
 function record(id){if(!fresh()||!window.obsIntelligence.validId(id))return null;return [data.signal,...(data.active||[]),...(data.history||[])].find(x=>x?.id===id)||null;}
 function healthState(row,tf,now){if(!row)return 'NOT CHECKED';if(now-row.checked>period[tf]+180000)return 'OVERDUE';return row.status==='OK'?(row.action==='WAIT'?'WAIT / OK':`${row.action} / OK`):row.status;}
 function paintHealth(){
   const root=el('cloud-health-rows');root.replaceChildren();
   if(!fresh()){text('cloud-health-status',error||'CHECKING CLOUD...');text('cloud-news-health','CALENDAR: NOT VERIFIED');text('cloud-push-health',window.obsCloud.notificationsEnabled()?'DEVICE PAIRED · PUSH DELIVERY NOT VERIFIED':'CLOUD ALERTS NOT PAIRED OR NOTIFICATION PERMISSION OFF');return;}
   const now=data.serverTime+Math.max(0,Date.now()-received),tick=data.meta?.last_tick;
   text('cloud-health-status',tick>0&&now-tick<=180000?`SCANNER HEARTBEAT: ${time(tick)}`:`SCANNER HEARTBEAT OVERDUE · LAST ${time(tick)}`);
   for(const asset of ['XAUUSD','BTCUSD'])for(const tf of Object.keys(tfLabel)){
     const row=data.health?.find(x=>x.combo===asset+'|'+tf),state=healthState(row,tf,now);
     const div=document.createElement('div');div.className='health-row';const left=document.createElement('span'),right=document.createElement('span'),detail=document.createElement('small'),last=document.createElement('small'),strong=document.createElement('strong');
     left.textContent=`${asset} · ${tfLabel[tf]}`;detail.textContent=row?.detail||'AWAITING FIRST SCHEDULED CHECK';left.append(detail);
     strong.textContent=state;strong.className=state.endsWith('/ OK')?'buy':state==='CLOSED'?'muted':state==='ERROR'?'sell':'wait';right.append(strong);last.textContent=`CHECK ${time(row?.checked)} · OK ${time(row?.last_success)}`;right.append(last);div.append(left,right);root.append(div);
   }
   text('cloud-news-health',`CLOUD CALENDAR: ${data.news?.status==='OK'&&now-data.news.checked<=360000?'OK':'UNAVAILABLE / STALE'} · LAST OK ${time(data.news?.checked)}`);
   text('cloud-push-health',`${window.obsCloud.notificationsEnabled()?'DEVICE PAIRED · NOTIFICATION PERMISSION ON':'DEVICE NOT READY FOR PUSH'} · LAST SCAN ACCEPTED ${data.monitor?.sent??0} TRADE PUSH REQUEST(S). DELIVERY IS NOT GUARANTEED.`);
 }
 function paintStats(){
   const metrics=el('performance-metrics'),s=fresh()?data.stats:null;metrics.hidden=!s;
   if(!s){text('performance-status',error||'LOADING TRACKED RESULTS...');return;}
   text('performance-status',`V12 BASELINE ${time(data.meta?.baseline)} · ${s.completed} COMPLETED SAMPLED OUTCOMES · ${s.unknown} UNVERIFIED EXCLUDED FROM RATES.`);
   text('perf-total',s.total.toLocaleString('en-US'));text('perf-active',s.active.toLocaleString('en-US'));text('perf-tp1',percent(s.tp1,s.completed));text('perf-tp2',percent(s.tp2,s.completed));text('perf-sl',percent(s.slBefore,s.completed));text('perf-unknown',s.unknown.toLocaleString('en-US'));
   text('perf-asset',s.assetBest?`${s.assetBest.name==='XAUUSD'?'GOLD':'BTC'} · ${percent(s.assetBest.tp1,s.assetBest.completed)}`:'NOT ENOUGH DATA / TIE');text('perf-tf',s.tfBest?`${tfLabel[s.tfBest.name]||s.tfBest.name} · ${percent(s.tfBest.tp1,s.tfBest.completed)}`:'NOT ENOUGH DATA / TIE');
 }
 function paint(){paintHealth();if(el('performance-panel').open)paintStats();window.dispatchEvent(new Event('obs-dashboard'));}
 async function refresh({signalId=null,forceStats=false}={}){
   if(!window.obsCloud.configured()){data=null;received=statsAt=0;error='PAIR CLOUD ALERTS TO VIEW SCANNER RESULTS.';paint();return null;}
   if(inflight){await inflight;if(!signalId&&(!forceStats||fresh()&&data.stats))return fresh()?data:null;}
   const wantStats=el('performance-panel').open&&(forceStats||!data?.stats||Date.now()-statsAt>300000),id=++generation;
   const task=(async()=>{try{
     const next=await window.obsCloud.dashboard({stats:wantStats,...(window.obsIntelligence.validId(signalId)?{signalId}:{})});
     if(next.pilot!=='V12'||!Array.isArray(next.history)||!Array.isArray(next.health)||!Array.isArray(next.active)||!Number.isFinite(next.serverTime))throw Error('V12 CLOUD UPDATE REQUIRED.');
     if(id!==generation)return null;
     if(!next.stats&&data?.stats)next.stats=data.stats;if(wantStats&&next.stats)statsAt=Date.now();
     data=next;received=Date.now();error='';paint();return next;
   }catch(e){if(id===generation){error='CLOUD RESULTS UNAVAILABLE. VERIFY V12 CLOUD DEPLOYMENT OR CONNECTIVITY.';paint();}return null;}})();
   inflight=task;try{return await task;}finally{if(inflight===task)inflight=null;}
 }
 window.obsDashboard=Object.freeze({refresh,record,fresh,history:()=>fresh()?data.history:[],error:()=>error,signal:()=>fresh()?data.signal:null});
 el('connection').addEventListener('click',()=>{const d=el('health-dialog');if(typeof d.showModal==='function')d.showModal();else d.setAttribute('open','');paintHealth();refresh();});
 el('health-refresh').addEventListener('click',()=>refresh());
 el('performance-panel').addEventListener('toggle',()=>{if(el('performance-panel').open){paintStats();refresh({forceStats:true});}});
 window.addEventListener('obs-cloud-settings',()=>{generation++;inflight=null;data=null;received=statsAt=0;refresh();});
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
 window.addEventListener('online',()=>refresh());
 setInterval(()=>{if(!document.hidden)refresh();},60000);refresh();
})();
