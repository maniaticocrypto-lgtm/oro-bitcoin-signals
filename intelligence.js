'use strict';
(function(){
// V13: validity, sampled hypothetical outcomes, and calendar helpers.
// Strategy votes, sizing, and trade execution are unchanged.
const TRACK_RULES=Object.freeze({maxEntryDriftR:.25,maxSampleAge:90000,maxGap:150000,newsLead:15*60000,newsCacheAge:6*60000});
const OPEN_OUTCOMES=new Set(['IN_PROGRESS','TP1_HIT','IN_PROGRESS_GAP','TP1_HIT_GAP']);
const positive=x=>Number.isFinite(x)&&x>0;
const recordId=(asset,tf,candle,action)=>`${asset}|${tf}|${candle}|${action}`;
const validId=x=>typeof x==='string'&&/^(XAUUSD)\|(5m|15m|30m|1h)\|\d{1,16}\|(BUY|SELL)$/.test(x);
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
 // Positive drift worsens the executable entry, negative drift improves it.
 const adverseDrift=d*(entry-s.entry);
 if(!(baseRisk>0)||!ratios||adverseDrift>TRACK_RULES.maxEntryDriftR*baseRisk+1e-8||ratios[0]<1.25-1e-9||ratios[1]<1.75-1e-9)return {state:'PRICE_MOVED',reason:'LIVE ENTRY MOVED TOO FAR IN THE ADVERSE DIRECTION OR ORIGINAL TARGETS NO LONGER MEET MINIMUM REWARD/RISK.',ratios};
 return {state:'ACTIVE',reason:'ORIGINAL ENTRY AND TARGETS REMAIN VALID.',ratios};
}

window.obsIntelligence=Object.freeze({TRACK_RULES,recordId,validId,entryValidity,validQuote});
})();

// Cloud history and health are read-only, authenticated by the existing paired device.
(function(){
 const el=id=>document.getElementById(id),text=(id,value)=>{el(id).textContent=value;};
 const tfLabel={'5m':'M5','15m':'M15','30m':'M30','1h':'H1'},period={'5m':300000,'15m':900000,'30m':1800000,'1h':3600000};
 let data=null,received=0,error='',inflight=null,statsAt=0,generation=0,assetFilter='XAUUSD',policyFilter='current';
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
   for(const asset of ['XAUUSD'])for(const tf of Object.keys(tfLabel)){
     const row=data.health?.find(x=>x.combo===asset+'|'+tf),state=healthState(row,tf,now);
     const div=document.createElement('div');div.className='health-row';const left=document.createElement('span'),right=document.createElement('span'),detail=document.createElement('small'),last=document.createElement('small'),strong=document.createElement('strong');
     left.textContent=`${asset} · ${tfLabel[tf]}`;detail.textContent=row?.detail||'AWAITING FIRST SCHEDULED CHECK';left.append(detail);
     strong.textContent=state;strong.className=state.endsWith('/ OK')?'buy':state==='CLOSED'?'muted':state==='ERROR'?'sell':'wait';right.append(strong);last.textContent=`CHECK ${time(row?.checked)} · OK ${time(row?.last_success)}`;right.append(last);div.append(left,right);root.append(div);
   }
   text('cloud-news-health',`CLOUD CALENDAR: ${data.news?.status==='OK'&&now-data.news.checked<=360000?'OK':'UNAVAILABLE / STALE'} · LAST OK ${time(data.news?.checked)}`);
   text('cloud-push-health',`${window.obsCloud.notificationsEnabled()?'DEVICE PAIRED · NOTIFICATION PERMISSION ON':'DEVICE NOT READY FOR PUSH'} · LAST SCAN ACCEPTED ${data.monitor?.sent??0} TRADE PUSH REQUEST(S). DELIVERY IS NOT GUARANTEED.`);
 }
 function paintStats(){
   const metrics=el('performance-metrics'),s=fresh()?(policyFilter==='current'?data.qualityStats?.[assetFilter]:policyFilter==='prior'?data.priorQualityStats?.[assetFilter]:assetFilter==='ALL'?data.stats:data.statsByAsset?.[assetFilter]):null;metrics.hidden=!s;
   if(!s){text('performance-status',error||'LOADING TRACKED RESULTS...');text('strategy-results','AWAITING VERIFIED CLOUD RESULTS.');return;}
   text('performance-status',`${s.completed} COMPLETED · ${s.unknown} UNVERIFIED`);
   text('perf-total',s.total.toLocaleString('en-US'));text('perf-active',s.active.toLocaleString('en-US'));text('perf-tp1',percent(s.tp1,s.completed));text('perf-tp2',percent(s.tp2,s.completed));text('perf-sl',percent(s.slBefore,s.completed));text('perf-unknown',s.unknown.toLocaleString('en-US'));
   const ranking=(r,label)=>!r?'NO RESULTS YET':r.tie?'TIE':`${label(r.name)} · ${percent(r.tp1,r.completed)} (N=${r.completed})`;
   text('perf-asset',ranking(s.assetBest,()=> 'GOLD'));text('perf-tf',ranking(s.tfBest,x=>tfLabel[x]||x));
   const root=el('strategy-results');root.replaceChildren();
   const rows=(policyFilter==='current'?data.qualityStats?.[assetFilter]?.strategies:policyFilter==='prior'?data.priorQualityStats?.[assetFilter]?.strategies:data.strategyStats?.[assetFilter])||[];
   for(const x of rows){const row=document.createElement('div'),name=document.createElement('strong'),counts=document.createElement('small'),hits=document.createElement('small');row.className='strategy-row';name.textContent=x.strategy;counts.textContent=`${x.total} ISSUED · ${x.completed} COMPLETE · ${x.active} ACTIVE · ${x.unknown} UNVERIFIED`;hits.textContent=`TP1 ${percent(x.tp1,x.completed)} · TP2 ${percent(x.tp2,x.completed)} · SL BEFORE TP1 ${percent(x.slBefore,x.completed)}`;const model=document.createElement('small');model.textContent=`MODEL EXPECTANCY ${Number.isFinite(x.expectancyR)?x.expectancyR.toFixed(2)+'R':'--'} · PF ${Number.isFinite(x.profitFactor)?x.profitFactor.toFixed(2):'--'} · N=${x.modelN||0}`;
     const frames=document.createElement('small');frames.textContent=(x.frames||[]).map(f=>`${tfLabel[f.tf]}: ${f.completed}/${f.total} COMPLETE`).join(' · ');
     row.append(name,counts,hits,model,frames);root.append(row);}
   if(!rows.length)root.textContent='STRATEGY RESULTS UNAVAILABLE.';
 }
 function paint(){paintHealth();paintAnalysis();if(el('performance-panel').open)paintStats();window.dispatchEvent(new Event('obs-dashboard'));}
 let historyLimit=10,diagnosticsAt=0;
 const consolePanel=el('analysis-console');
 function paintAnalysis(){
   if(!consolePanel?.open)return;
   const openFrames=new Set([...el('analysis-frames').querySelectorAll('details[open]')].map(x=>x.dataset.frame));
   const ids=['analysis-counts','analysis-frames','analysis-engines','analysis-rejections','analysis-recent'];
   for(const id of ids)el(id).replaceChildren();
   const d=fresh()?data.diagnostics:null;
   if(!d?.available){text('analysis-status',d?'DIAGNOSTIC STORAGE UNAVAILABLE':'AWAITING VERIFIED CLOUD DIAGNOSTICS');return;}
   const now=data.serverTime+Math.max(0,Date.now()-received),stale=now-d.asOf>180000;
   text('analysis-status',`${stale?'DIAGNOSTIC SNAPSHOT OVERDUE':'CLOUD JOURNAL'} · ${time(d.asOf)} · ${cloudHealthy()?'SCANNER HEARTBEAT OK':'SCANNER HEARTBEAT OVERDUE'} · 24H COUNTERS ${d.summaryAsOf?time(d.summaryAsOf)+(now-d.summaryAsOf>900000?' OVERDUE':''):'NOT AVAILABLE'}`);
   const make=(id,title,lines)=>{const row=document.createElement('div');row.className='strategy-row';const h=document.createElement('strong');h.textContent=title;row.append(h);for(const line of lines){const x=document.createElement('small');x.textContent=line;row.append(x);}el(id).append(row);};
   for(const [name,value] of [['RECORDED SCANS',d.counts?.scans],['CANDIDATES',d.counts?.candidates],['SIGNALS ISSUED',d.counts?.issued],['MARKET CLOSED',d.counts?.closed]]){const cell=document.createElement('div'),k=document.createElement('small'),v=document.createElement('strong');k.textContent=name;v.textContent=String(value??'--');cell.append(k,v);el('analysis-counts').append(cell);}
   const n=x=>Number.isFinite(x)?x.toFixed(3):'--',st=x=>Number.isFinite(x)?(x/1000).toFixed(0)+'s':'--';
   for(const tf of Object.keys(tfLabel)){
     const x=d.latest.find(r=>r.tf===tf);if(!x){make('analysis-frames',tfLabel[tf],['NO V17.0 SCAN RECORDED']);continue;}
     const lines=[`${time(x.finished)} · ${x.status}${now-x.finished>period[tf]+180000?' · OVERDUE':''}`,x.detail,`REGIME ${x.regime||'NOT EVALUATED'} · ATR ${n(x.atr)} · ${x.issueDecision||'NO ENTRY DECISION'}`,`QUOTE ${x.quote?.state||'UNAVAILABLE'} · AGE AT CHECK ${st(x.quote?.age)} · SPREAD ${x.quote?.bid!=null&&x.quote?.ask!=null?n(x.quote.ask-x.quote.bid):'--'}`,`CLOSED CANDLES ${x.bars?.count??'NOT CHECKED'} · LAST OPEN ${time(x.bars?.last)}`];
     if(x.context)lines.push(...x.context.frames.map(y=>`${y.tf.toUpperCase()} · ${y.count} BARS · LAST OPEN ${time(y.last)} · ${y.direction===1?'UP':y.direction===-1?'DOWN':y.direction===0?'NEUTRAL':'UNVERIFIED'}`));
     if(x.quant||x.shadow?.quant){const v=x.quant||x.shadow.quant;lines.push(`ENGINE ${x.mode||'--'} · ${v.ready?'QUANT READY':v.reason}`,`GARCH σ ${n(v.garchSigma)} · EWMA σ ${n(v.ewmaSigma)} (USD / BAR)`,`VOL RATIO ${n(v.volRatio)} · MAD Z ${n(v.madZ)} · CUSUM ${v.cusum??'--'} · REGIME ${v.regime||'--'}`,`INITIAL STOP FACTOR ${n(v.stopFactor)} · ${v.shock?'ABNORMAL MOVEMENT / WAIT':'NO SHOCK'}`);if(x.shadow)lines.push(`SHADOW ONLY: ${x.shadow.action} · ${x.shadow.detail}`);}
     if(x.context?.reason)lines.push(x.context.reason);if(x.precheckReason)lines.push(x.precheckReason);
     for(const r of x.trace||[])lines.push(`${r.engine} ${r.side||''} · ${r.stage.replaceAll('_',' ')}${Number.isFinite(r.score)?' · '+r.score+'%':''} · ${r.reason}`);
     const details=document.createElement('details');details.className='analysis-frame';details.dataset.frame=tf;details.open=openFrames.has(tf);const summary=document.createElement('summary');summary.textContent=`${tfLabel[tf]} · ${x.status}${x.action?' / '+x.action:''} · ${time(x.finished)}`;details.append(summary);const container=document.createElement('div');container.className='strategy-row';for(const line of lines){const t=document.createElement('small');t.textContent=line;container.append(t);}details.append(container);el('analysis-frames').append(details);
   }
   if(!d.counts)make('analysis-engines','COUNTERS NOT AVAILABLE',[]);
   else for(const engine of ['TREND','REVERSAL','PULLBACK','BREAKOUT','LIQUIDITY','RANGE']){const count=stage=>d.engines.filter(x=>x.engine===engine&&x.stage===stage).reduce((n,x)=>n+x.n,0);const q=count('QUALITY_REJECT'),r=count('SETUP_REJECT'),a=count('QUALIFIED');make('analysis-engines',engine,[`${q+r+a} CANDIDATES · ${q} QUALITY REJECTED · ${r} SETUP REJECTED · ${a} QUALIFIED`,`${count('NO_TRIGGER')} NO TRIGGER · ${count('NOT_ELIGIBLE')} NOT ELIGIBLE (DIRECTION CHECKS)`]);}
   if(!d.counts)make('analysis-rejections','COUNTERS NOT AVAILABLE',[]);else if(!d.rejections.length)make('analysis-rejections','NO CANDIDATE REJECTIONS RECORDED',[]);
   for(const x of d.rejections)make('analysis-rejections',x.reason,[`${x.n} · ${x.stage.replaceAll('_',' ')}`]);
   for(const x of d.recent.slice(0,20))make('analysis-recent',`${time(x.finished)} · ${tfLabel[x.tf]||x.tf} · ${x.status}`,[x.detail,x.issueDecision||'NO ENTRY DECISION']);
 }
 consolePanel?.addEventListener('toggle',()=>{if(consolePanel.open){paintAnalysis();refresh({forceDiagnostics:true});}});
 el('analysis-refresh')?.addEventListener('click',()=>refresh({forceDiagnostics:true}));
 async function refresh({signalId=null,forceStats=false,loadMore=false,forceDiagnostics=false}={}){
   if(!window.obsCloud.configured()){data=null;received=statsAt=0;error='UNLOCK OWNER ACCESS IN SETTINGS OR PAIR ALERTS TO VIEW CLOUD RESULTS.';paint();return null;}
   if(inflight){await inflight;if(!forceDiagnostics&&!loadMore&&!signalId&&(!forceStats||fresh()&&data.stats))return fresh()?data:null;}
   const wantStats=el('performance-panel').open&&(forceStats||!data?.stats||Date.now()-statsAt>=55000),id=++generation;
   const wantDiagnostics=!!consolePanel?.open&&(forceDiagnostics||!data?.diagnostics||Date.now()-diagnosticsAt>=120000);
   const task=(async()=>{try{
     const next=await window.obsCloud.dashboard({stats:wantStats,diagnostics:wantDiagnostics,historyLimit,...(window.obsIntelligence.validId(signalId)?{signalId}:{})});
     if(next.pilot!=='V13.1'||next.release!=='17.0'||next.assetPolicy!=='gold-only-v1'||!['multi-six-volatility-v3','quant-six-v1'].includes(next.strategyPolicy)||!Array.isArray(next.history)||!Array.isArray(next.health)||!Array.isArray(next.active)||!Number.isFinite(next.serverTime))throw Error('V17.0 GOLD CLOUD UPDATE REQUIRED.');
     if(id!==generation)return null;
     if(!next.stats&&data?.stats&&next.strategyPolicy===data.strategyPolicy){next.stats=data.stats;next.statsByAsset=data.statsByAsset;next.strategyStats=data.strategyStats;next.qualityStats=data.qualityStats;next.priorQualityStats=data.priorQualityStats;}if(wantStats&&next.stats)statsAt=Date.now();
     if(!wantDiagnostics&&data?.diagnostics)next.diagnostics=data.diagnostics;if(wantDiagnostics)diagnosticsAt=Date.now();
     data=next;received=Date.now();error='';paint();return next;
   }catch(e){if(id===generation){error='CLOUD RESULTS UNAVAILABLE. CHECK CONNECTIVITY AND V17.0 CLOUD DEPLOYMENT.';paint();}return null;}})();
   inflight=task;try{return await task;}finally{if(inflight===task)inflight=null;}
 }
 function cloudHealthy(){return fresh()&&Number.isFinite(data.meta?.last_tick)&&data.serverTime+Math.max(0,Date.now()-received)-data.meta.last_tick<=180000;}
 function diagnostics(asset){if(!cloudHealthy())return '';const row=(data.health||[]).filter(h=>h.combo?.startsWith(asset+'|')).sort((a,b)=>b.checked-a.checked)[0];return row?`${tfLabel[row.combo.split('|')[1]]||''} · ${row.detail||row.status}`:'';}
 function actionable(asset,q,preferred){
   if(asset!=='XAUUSD'||!cloudHealthy())return null;const now=Date.now();
   const pool=[...data.active];if(preferred?.sid&&data.signal?.id===preferred.sid&&!pool.some(s=>s.id===preferred.sid))pool.push(data.signal);
   return pool.filter(s=>s.asset===asset&&['multi-six-volatility-v3','quant-six-v1'].includes(data.strategyPolicy)&&data.engineMode!=='SHADOW'&&s.strategy_policy===data.strategyPolicy&&s.created>=(data.modeChangedAt||0)&&s.outcome==='IN_PROGRESS'&&s.entry_state==='ACTIVE'&&s.score>=(['5m','15m'].includes(s.tf)?80:90)&&s.rr1>=1.25&&s.rr2>=1.75&&(!preferred||s.tf===preferred.tf&&(!preferred.sid||s.id===preferred.sid)&&(!preferred.action||s.action===preferred.action)&&(!preferred.candle||s.candle===preferred.candle)&&(!preferred.expiresAt||now<preferred.expiresAt))&&data.health.some(h=>h.combo===s.asset+'|'+s.tf&&h.status==='OK'&&h.action===s.action&&h.valid_until>now)&&window.obsIntelligence.entryValidity(s,q,now).state==='ACTIVE').sort((a,b)=>b.created-a.created||b.score-a.score||a.id.localeCompare(b.id))[0]||null;
 }
 async function moreHistory(){if(!fresh()||!data.historyHasMore||historyLimit>=500)return null;historyLimit=Math.min(500,historyLimit+10);return refresh({loadMore:true});}
 window.obsDashboard=Object.freeze({refresh,moreHistory,historyHasMore:()=>fresh()&&!!data.historyHasMore&&historyLimit<500,historyLimit:()=>historyLimit,activeCount:()=>fresh()?data.active.length:0,record,fresh,cloudHealthy,actionable,diagnostics,history:()=>fresh()?data.history:[],serverTime:()=>fresh()?data.serverTime:0,error:()=>error,signal:()=>fresh()?data.signal:null});
 el('connection').addEventListener('click',()=>{const d=el('health-dialog');if(typeof d.showModal==='function')d.showModal();else d.setAttribute('open','');paintHealth();refresh();});
 el('health-refresh').addEventListener('click',()=>refresh());
 const policyButtons=[...el('signal-policy-filter').querySelectorAll('button[data-policy]')];
 for(const b of policyButtons)b.addEventListener('click',()=>{if(!['current','prior','all'].includes(b.dataset.policy))return;policyFilter=b.dataset.policy;for(const button of policyButtons)button.setAttribute('aria-pressed',String(button===b));paintStats();refresh({forceStats:true});});
 el('performance-panel').addEventListener('toggle',()=>{if(el('performance-panel').open){paintStats();refresh({forceStats:true});}});
 for(const event of ['obs-cloud-settings','obs-owner-access'])window.addEventListener(event,()=>{generation++;inflight=null;data=null;received=statsAt=0;refresh();});
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
 window.addEventListener('online',()=>refresh());
 setInterval(()=>{if(!document.hidden)refresh();},15000);refresh();
})();
