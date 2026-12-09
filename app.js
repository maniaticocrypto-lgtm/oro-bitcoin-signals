'use strict';
const $ = id => document.getElementById(id);
const API = 'https://biquote.io/api';
const INTERVALS = {'1m':60000,'5m':300000,'15m':900000,'30m':1800000,'1h':3600000,'4h':14400000,'1d':86400000};
const MAX_QUOTE_AGE = 300000;
const HISTORY_KEY = 'obs-history';
const ASSET_KEY = 'obs-selected-asset-v1';
const isAsset = asset => asset==='XAUUSD';
function rememberAsset(asset){if(isAsset(asset))try{localStorage.setItem(ASSET_KEY,asset);}catch{}}
function rememberedAsset(){try{const asset=localStorage.getItem(ASSET_KEY);return isAsset(asset)?asset:'XAUUSD';}catch{return 'XAUUSD';}}
// Conservative, uncalibrated setup rules. Ratios use the displayed execution-side levels.
const STRUCTURE_RULES=Object.freeze({lookback:120,pivotBars:2,zoneAtr:.25,targetBufferAtr:.10,minRR1:1.25,minRR2:1.75});
// Experimental V15.4: per-asset closed-frame ATR floors and structural buffers.
const STOP_RULES=Object.freeze({XAUUSD:Object.freeze({minStopAtr:1.50,stopBufferAtr:.50})});
// V11: entry frames only; H4/D1 are contextual, never signal generators.
const ENTRY_TFS=Object.freeze(['5m','15m','30m','1h']);
const CONTEXT_TFS=Object.freeze(['4h','1d']);
// Commission-free, swap-free intraday baseline, not a verified broker quote.
// Keep the observed FEED spread guard; do not add an arbitrary spread surcharge.
// Optional verified extra round-trip costs are USD per unit of underlying exposure.
const COST_RULES=Object.freeze({maxSpreadAtr:.15,extraRoundTrip:Object.freeze({XAUUSD:0})});
function higherContext(rows,q,now=Date.now()) {
  const items=[];
  if(!q?.fresh||now>=q.validUntil)return {ready:false,items,reason:'FRESH QUOTE REQUIRED FOR HIGHER-TIMEFRAME CONTEXT.'};
  const ref=positive(q.bid)&&positive(q.ask)?(q.bid+q.ask)/2:q.price;
  for(const tf of CONTEXT_TFS){
    const c=rows.get(tf),step=INTERVALS[tf],maxAge=(tf==='1d'?3:2)*step;
    const closeTime=c?.length?c.at(-1).time+step:NaN;
    if(!c||c.length<60||!Number.isFinite(closeTime)||now<closeTime||now>=closeTime+maxAge)return {ready:false,items,reason:`${tf.toUpperCase()} CONTEXT MISSING OR STALE. WAIT FOR FRESH CLOSED CANDLES.`};
    try {
      const a=analyze(c),last=c.at(-1),diff=a.e20-a.e50;
      if(!positive(a.av))throw Error('INVALID ATR');
      const direction=Math.abs(diff)<=.25*a.av?0:diff>0&&last.close>a.e20?1:diff<0&&last.close<a.e20?-1:0;
      items.push({tf,direction,zones:findStructureLevels(c,ref,a.av),expiresAt:closeTime+maxAge});
    }catch{return {ready:false,items,reason:`${tf.toUpperCase()} CONTEXT COULD NOT BE VERIFIED.`};}
  }
  return {ready:true,items,expiresAt:Math.min(...items.map(x=>x.expiresAt))};
}
function applyIntradayFilters(asset,tf,setup,q,av,context,costRules=COST_RULES) {
  if(asset!=='XAUUSD')return {action:'WAIT',levels:null,ratios:null,reason:'GOLD ONLY'};
  if(!ENTRY_TFS.includes(tf))return {action:'WAIT',levels:null,ratios:null,reason:'HIGHER TIMEFRAME IS CONTEXT ONLY.'};
  if(!setup||setup.action==='WAIT')return setup;
  const fail=(reason,ratios=null)=>({action:'WAIT',levels:null,ratios,reason});
  if(!context?.ready)return fail(context?.reason||'HIGHER-TIMEFRAME CONTEXT UNAVAILABLE.');
  const spread=q.ask-q.bid;
  if(!positive(av)||!Number.isFinite(spread)||spread<0)return fail('VALID SPREAD AND ATR REQUIRED.');
  if(spread>av*costRules.maxSpreadAtr)return fail(`FEED SPREAD TOO WIDE RELATIVE TO THIS TIMEFRAME: ABOVE ${costRules.maxSpreadAtr*100}% OF ATR.`);
  const buy=setup.action==='BUY',d=buy?1:-1,l=setup.levels;
  // Execution-side levels already include the current feed spread. No extra
  // spread reserve or overnight swap is assumed. Extra fees are opt-in only.
  const configured=costRules.extraRoundTrip[asset]??0;
  if(!Number.isFinite(configured)||configured<0)return fail('INVALID CONFIGURED EXTRA TRADING COST.');
  const cost=configured===0?0:Math.ceil(configured*100-1e-9);
  const risk=Math.round(d*(l.entry-l.sl)*100),r1=Math.round(d*(l.tp1-l.entry)*100),r2=Math.round(d*(l.tp2-l.entry)*100);
  if(!Number.isSafeInteger(cost)||cost<0||risk<=0)return fail('INVALID ESTIMATED TRADING COST OR RISK.');
  const ratios=[(r1-cost)/(risk+cost),(r2-cost)/(risk+cost)];
  if(4*(r1-cost)<5*(risk+cost)||4*(r2-cost)<7*(risk+cost))return fail(`INSUFFICIENT REWARD AFTER FEED SPREAD AND CONFIGURED COSTS: TP1 1:${ratios[0].toFixed(3)} / TP2 1:${ratios[1].toFixed(3)}. REQUIRED 1:1.25 / 1:1.75.`,ratios);
  // A confirmed H4/D1 barrier inside the target path vetoes the setup. Keep the
  // original entry-TF SL and TPs; no higher-TF levels displayed or substituted.
  for(const item of context.items){
    const zones=buy?item.zones.resistances:item.zones.supports;
    const currentExit=buy?q.bid:q.ask;
    for(const z of zones){
      const edge=(buy?z.low:z.high)-d*spread/2;
      // The already planned TP1 barrier is expected on the path to TP2.
      // Ignore only a matching zone at/after TP1, not any earlier barrier.
      const first=setup.target1Zone;
      const tolerance=Math.max(.01,av*STRUCTURE_RULES.zoneAtr);
      const sameFirst=first&&z.low<=first.high+tolerance&&z.high>=first.low-tolerance&&d*(edge-l.tp1)>=-1e-8;
      if(!sameFirst&&d*(edge-currentExit)>0&&d*(l.tp2-edge)>=-1e-8)return fail(`${item.tf.toUpperCase()} MARKET STRUCTURE OBSTRUCTS THE TARGET PATH. ORIGINAL TARGETS NOT CHANGED.`);
    }
  }
  const alignment=context.items.reduce((n,item)=>n+(item.direction===d?1:item.direction===-d?-1:0),0);
  return {...setup,grossRatios:setup.ratios,ratios,extraCost:cost/100,alignment,contextExpiresAt:context.expiresAt,reason:setup.reason+' HIGHER-TIMEFRAME STRUCTURE AND FEED SPREAD FILTERS PASSED.'};
}

const SCAN_TFS=Object.freeze([...ENTRY_TFS,...CONTEXT_TFS]);
const POLL_MS=5000, BOUNDARY_DELAY=5000;
let requestId=0, activeRequest=null, expiryTimer=null, scanTimer=null, preferredAlert=null;
const candleCache=new Map(), lastDisplayed=new Map(), previousMarketState=new Map();
const streamTicks=new Map(), restQuotes=new Map(), restCheckedAt=new Map(), streamInvalid=new Set();
let streamSocket=null,streamRetry=null,streamPing=null,streamHandshake=null,streamDelay=2000,streamLastPaint=0,visibleOfficial=null;
const signalVisible=()=>!document.hidden&&!$('view-signals').hidden;
function liveQuote(asset,base){
 const now=Date.now(),tick=streamTicks.get(asset),rest=base||restQuotes.get(asset);
 if(!rest?.fresh||rest.state!=='open'||now-(restCheckedAt.get(asset)||0)>30000||now>=rest.validUntil||!tick||now-tick.time>10000||tick.time>now+2000||tick.time<rest.time)return null;
 return {...tick,fresh:true,state:'open',age:Math.max(0,now-tick.time),validUntil:Math.min(now+10000,rest.validUntil),stream:true};
}
function preferLive(asset,base){return liveQuote(asset,base)||base;}
function stopStream(){clearTimeout(streamRetry);clearTimeout(streamHandshake);clearInterval(streamPing);streamRetry=streamHandshake=streamPing=null;const ws=streamSocket;streamSocket=null;streamTicks.clear();if(ws)try{ws.close();}catch{}}
function retryStream(){if(!signalVisible()||streamRetry)return;streamRetry=setTimeout(()=>{streamRetry=null;startStream();},streamDelay);streamDelay=Math.min(30000,streamDelay*2);}
function startStream(){if(!signalVisible()||streamSocket||streamRetry||typeof WebSocket!=='function')return;
 let ws;try{ws=new WebSocket('wss://biquote.io/hubs/tick');}catch{retryStream();return;}streamSocket=ws;
 const send=o=>{if(ws===streamSocket&&ws.readyState===1)ws.send(JSON.stringify(o)+'\u001e');};let handshake=false;
 streamHandshake=setTimeout(()=>{if(streamSocket===ws)ws.close();},10000);
 ws.onopen=()=>send({protocol:'json',version:1});
 ws.onmessage=event=>{if(streamSocket!==ws||typeof event.data!=='string')return;
  for(const part of event.data.split('\u001e')){if(!part)continue;let m;try{m=JSON.parse(part);}catch{continue;}
   if(!handshake){if(m.error){ws.close();return;}handshake=true;clearTimeout(streamHandshake);streamHandshake=null;send({type:1,invocationId:'onyx-sub',target:'Subscribe',arguments:[['XAUUSD']]});streamPing=setInterval(()=>send({type:6}),15000);continue;}
   if(m.type===7||(m.type===3&&m.invocationId==='onyx-sub'&&m.error)){ws.close();return;}
   if(m.type!==1||String(m.target).toLowerCase()!=='receivetick')continue;
   const t=m.arguments?.[0],asset=String(t?.symbol||'').toUpperCase(),bid=Number(t?.bid),ask=Number(t?.ask),time=Date.parse(t?.timestamp||'');
   if(!isAsset(asset)||!positive(bid)||!positive(ask)||ask<bid||!Number.isFinite(time)||Date.now()-time>10000||time>Date.now()+2000||time<(streamTicks.get(asset)?.time||0))continue;
   streamDelay=2000;streamTicks.set(asset,{price:(bid+ask)/2,bid,ask,time});
   if(!signalVisible()||$('asset').value!==asset||Date.now()-streamLastPaint<250)continue;
   const q=liveQuote(asset);if(!q)continue;streamLastPaint=Date.now();renderQuote(q);
   // Quote display is live; orders and official signals remain cloud-authoritative.
   // A tick outside the original entry window hides actionable levels immediately.
   const r=visibleOfficial;if(r?.asset===asset){const v=intel.entryValidity(r,q,Date.now());if(v.state!=='ACTIVE'){
     if(['INVALIDATED','TARGET_REACHED'].includes(v.state)){streamInvalid.add(r.id);if(streamInvalid.size>100)streamInvalid.delete(streamInvalid.values().next().value);}
     visibleOfficial=null;setSignal('WAIT');clearLevels();setValidity(v.state);text('status','LIVE ENTRY NO LONGER QUALIFIES.');text('explanation',v.reason+' OFFICIAL OUTCOME REMAINS IN CLOUD HISTORY.');
   }}
  }
 };
 ws.onerror=()=>{try{ws.close();}catch{}};
 ws.onclose=()=>{if(streamSocket!==ws)return;stopStream();if(signalVisible()){const q=restQuotes.get($('asset').value);if(q&&Date.now()<q.validUntil)renderQuote(q);else text('price-state','LIVE STREAM RECONNECTING · WAITING FOR QUOTE');}retryStream();};
}
function syncStream(){if(signalVisible())startStream();else stopStream();}
const fmt = n => Number.isFinite(n) ? n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}) : '--';
const num = n => (n === null || n === undefined || n === '' || typeof n === 'boolean') ? NaN : Number(n);
const positive = n => Number.isFinite(n) && n > 0;
const stamp = t => Number.isFinite(t) ? new Date(t).toLocaleString('en-US',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}) : 'UNKNOWN TIME';
const text = (id, value) => { $(id).textContent = value; };

// The provider sends mid/bid/ask, not a meaningful CFD last-trade price.
function parseQuote(raw, asset, now = Date.now()) {
  if(asset!=='XAUUSD')throw Error('GOLD ONLY');
  const q = raw?.data ?? raw;
  if (!q || typeof q !== 'object') throw Error('INVALID QUOTE RESPONSE');
  if (q.symbol && String(q.symbol).toUpperCase() !== asset) throw Error('WRONG QUOTE SYMBOL');
  const mid = num(q.mid), bid = num(q.bid), ask = num(q.ask);
  const price = positive(mid) ? mid : positive(bid) && positive(ask) && ask >= bid ? (bid+ask)/2 : NaN;
  if (!positive(price)) throw Error('NO VALID MID PRICE');
  const time = Date.parse(q.timestamp ?? q.lastQuoteAt ?? '');
  const reported = num(q.quoteAgeSeconds);
  const age = Number.isFinite(time) ? Math.max(0, now-time, Number.isFinite(reported) && reported >= 0 ? reported*1000 : 0) : Infinity;
  const state = String(q.marketState ?? '').toLowerCase();
  const fresh = state === 'open' && q.stale === false && Number.isFinite(time) && time <= now+30000 && age < MAX_QUOTE_AGE;
  const validSpread=positive(bid)&&positive(ask)&&ask>=bid;
  return {price,bid:validSpread?bid:null,ask:validSpread?ask:null,time,age,state,fresh,validUntil:fresh ? now+MAX_QUOTE_AGE-age : now};
}

// biquote /ohlc returns {symbol, interval, bars:[...]} newest first.
// Discard unfinished bars, duplicates, invalid values and future bars, then sort.
function parseBars(raw, asset, tf, now = Date.now()) {
  if(asset!=='XAUUSD')throw Error('GOLD ONLY');
  const body = raw?.data && !Array.isArray(raw.data) ? raw.data : raw;
  if (body?.symbol && String(body.symbol).toUpperCase() !== asset) throw Error('WRONG CANDLE SYMBOL');
  if (body?.interval && String(body.interval).toLowerCase() !== tf) throw Error('WRONG CANDLE TIMEFRAME');
  const rows = Array.isArray(body) ? body : body?.bars ?? body?.candles ?? body?.ohlc ?? body?.data;
  if (!Array.isArray(rows)) throw Error('CANDLE RESPONSE HAS NO BARS ARRAY');
  const interval = INTERVALS[tf];
  const closed = new Map();
  for (const r of rows) {
    if (!r || r.isOpen === true) continue;
    const openTime = Date.parse(r.openTime ?? r.timestamp ?? r.time ?? '');
    const open = num(r.open ?? r.o), high = num(r.high ?? r.h), low = num(r.low ?? r.l), close = num(r.close ?? r.c);
    if (!Number.isFinite(openTime) || openTime+interval > now || ![open,high,low,close].every(positive)) continue;
    if (high < Math.max(open,close,low) || low > Math.min(open,close,high)) continue;
    if (!closed.has(openTime)) closed.set(openTime,{time:openTime,open,high,low,close});
  }
  return [...closed.values()].sort((a,b)=>a.time-b.time);
}

// SMA initialization and a chronological EMA series. Missing warm-up is null.
function emaSeries(values,p) {
  const result = new Array(values.length).fill(null);
  if (values.length < p) return result;
  let value = values.slice(0,p).reduce((a,b)=>a+b,0)/p;
  result[p-1] = value;
  const k = 2/(p+1);
  for (let i=p;i<values.length;i++) { value += k*(values[i]-value); result[i]=value; }
  return result;
}
const ema = (values,p) => emaSeries(values,p).at(-1) ?? null;
function rsi(values,p=14) {
  if (values.length <= p) return null;
  let gain=0, loss=0;
  for (let i=1;i<=p;i++) { const d=values[i]-values[i-1]; gain+=Math.max(d,0); loss+=Math.max(-d,0); }
  gain/=p; loss/=p;
  for (let i=p+1;i<values.length;i++) { const d=values[i]-values[i-1]; gain=(gain*(p-1)+Math.max(d,0))/p; loss=(loss*(p-1)+Math.max(-d,0))/p; }
  return loss === 0 ? (gain === 0 ? 50 : 100) : 100-100/(1+gain/loss);
}
function atr(c,p=14) {
  if (c.length <= p) return null;
  const tr=c.slice(1).map((x,i)=>Math.max(x.high-x.low,Math.abs(x.high-c[i].close),Math.abs(x.low-c[i].close)));
  let value=tr.slice(0,p).reduce((a,b)=>a+b,0)/p;
  for (let i=p;i<tr.length;i++) value=(value*(p-1)+tr[i])/p;
  return value;
}
function macdValues(values) {
  const fast=emaSeries(values,12), slow=emaSeries(values,26);
  const line=values.map((_,i)=>fast[i]===null || slow[i]===null ? null : fast[i]-slow[i]).filter(x=>x!==null);
  return {macd:line.at(-1)??null,signal:ema(line,9)};
}
function minAgreement(tf){return tf==='5m'||tf==='15m'?80:90;}
function analyze(c,tf=null) {
  if (c.length<60) throw Error(`ONLY ${c.length} CLOSED CANDLES; 60 REQUIRED`);
  const closes=c.map(x=>x.close), e20=ema(closes,20), e50=ema(closes,50), e200=ema(closes,200);
  const rv=rsi(closes), av=atr(c), {macd,signal}=macdValues(closes), last=c.at(-1);
  let bull=0,bear=0,neutral=0,why=[];
  function factor(direction, reason) {
    if (direction>0) bull++; else if (direction<0) bear++; else neutral++;
    why.push(reason);
  }
  function compare(a,b,label) {
    const d=Math.sign(a-b);
    factor(d,`${label}: ${d>0?'BULLISH':d<0?'BEARISH':'NEUTRAL'}.`);
  }
  compare(last.close,e20,'CLOSE VS EMA 20');
  compare(e20,e50,'EMA 20 VS EMA 50');
  if (e200!==null) compare(last.close,e200,'CLOSE VS EMA 200');
  else why.push(`EMA 200 UNAVAILABLE: ${c.length}/200 CLOSED CANDLES. NOT COUNTED AS A VOTE.`);
  factor(rv>=52&&rv<=70?1:rv<=48&&rv>=30?-1:0,`RSI ${rv.toFixed(1)}: ${rv>=52&&rv<=70?'BULLISH':rv<=48&&rv>=30?'BEARISH':'NEUTRAL / EXTREME'}.`);
  compare(macd,signal,'MACD VS SIGNAL LINE');
  compare(last.close,last.open,'LAST CLOSED CANDLE');
  const candle=last.close>last.open?'BULLISH CANDLE':last.close<last.open?'BEARISH CANDLE':'NEUTRAL CANDLE';
  const total=bull+bear+neutral;
  const score=Math.round(100*Math.max(bull,bear)/total);
  const threshold=minAgreement(tf),fast=threshold===80,d=bull>bear?1:-1;
  const trendOK=d*(last.close-e20)>0&&d*(e20-e50)>0;
  const momentumOK=d*(macd-signal)>0||(d===1?rv>=52&&rv<=70:rv>=30&&rv<=48);
  const strong=total>=5&&positive(av)&&score>=threshold&&(fast?Math.max(bull,bear)>=4&&total-Math.max(bull,bear)<=1&&trendOK&&momentumOK:Math.abs(bull-bear)>=4);
  const bias=strong?(bull>bear?'BUY':'SELL'):'WAIT';
  return {score,bias,bull,bear,neutral,total,rv,av,e20,e50,e200,macd,signal,candle,why,strong,threshold,trendOK,momentumOK};
}

// Pivots and zones are derived exclusively from the selected timeframe's closed mid-price candles.
// A level is active only until a later closed candle breaks it. No role reversal is assumed.
function confirmedPivots(c,lookback=STRUCTURE_RULES.lookback) {
  const recent=c.slice(-lookback), highs=[], lows=[], n=STRUCTURE_RULES.pivotBars;
  for(let i=n;i<recent.length-n;i++) {
    const x=recent[i], left=recent.slice(i-n,i), right=recent.slice(i+1,i+n+1);
    if(left.every(b=>x.high>=b.high)&&right.every(b=>x.high>b.high)) highs.push({price:x.high,index:i,time:x.time});
    if(left.every(b=>x.low<=b.low)&&right.every(b=>x.low<b.low)) lows.push({price:x.low,index:i,time:x.time});
  }
  return {recent,highs,lows};
}
function clusterLevels(pivots,tolerance) {
  const zones=[];
  for(const p of [...pivots].sort((a,b)=>a.price-b.price||a.index-b.index)) {
    const z=zones.at(-1);
    // Bound the full zone width; avoid merging distant levels through a chain of small gaps.
    if(z&&p.price-z.low<=tolerance) {
      z.high=p.price; z.count++; z.time=Math.max(z.time,p.time);
    } else zones.push({low:p.price,high:p.price,count:1,time:p.time});
  }
  return zones;
}
function findStructureLevels(c,reference,av) {
  if(!positive(reference)||!positive(av)) return {supports:[],resistances:[]};
  const {recent,highs,lows}=confirmedPivots(c);
  const activeHigh=highs.filter(p=>p.price>reference&&!recent.slice(p.index+1).some(b=>b.close>p.price));
  const activeLow=lows.filter(p=>p.price<reference&&!recent.slice(p.index+1).some(b=>b.close<p.price));
  const tolerance=Math.max(.01,av*STRUCTURE_RULES.zoneAtr);
  return {supports:clusterLevels(activeLow,tolerance).reverse(),resistances:clusterLevels(activeHigh,tolerance)};
}
function roundCents(n,up) {
  const v=n*100, nearest=Math.round(v);
  // Avoid floating-point noise at exact cent boundaries.
  return Math.abs(v-nearest)<1e-7?nearest:up?Math.ceil(v):Math.floor(v);
}
function evaluateSetup(bias,q,av,structure,asset) {
  const fail=(reason,ratios=null)=>({action:'WAIT',levels:null,reason,ratios});
  if(bias!=='BUY'&&bias!=='SELL') return fail('NO HIGH-CONFLUENCE DIRECTION.');
  if(!positive(av)) return fail('VALID ATR IS REQUIRED FOR STRUCTURE BUFFERS.');
  const rule=Object.hasOwn(STOP_RULES,asset)?STOP_RULES[asset]:null;
  if(!rule) return fail('UNKNOWN ASSET: VOLATILITY STOP POLICY REQUIRED.');
  if(!q||!q.fresh||!positive(q.bid)||!positive(q.ask)||q.ask<q.bid) return fail('VALID, RECENT BID AND ASK REQUIRED TO CHECK SPREAD AND RISK.');
  const buy=bias==='BUY', direction=buy?1:-1;
  const spread=q.ask-q.bid, halfSpread=spread/2;
  const stopZones=buy?structure.supports:structure.resistances;
  const targetZones=buy?structure.resistances:structure.supports;
  const stop=stopZones[0], target1=targetZones[0], target2=targetZones[1];
  const stopName=buy?'SUPPORT':'RESISTANCE', targetName=buy?'RESISTANCE':'SUPPORT';
  if(!stop) return fail(`NO ACTIVE ${stopName} FOR A STRUCTURE-BASED STOP.`);
  if(!target1||!target2) return fail(`NEED TWO DISTINCT ACTIVE ${targetName} ZONES FOR TP1 AND TP2. NO ARTIFICIAL TARGETS.`);
  const stopBuffer=Math.max(.01,av*rule.stopBufferAtr);
  const targetBuffer=Math.max(.01,av*STRUCTURE_RULES.targetBufferAtr);
  const stopAnchor=buy?stop.low:stop.high;
  const firstAnchor=buy?target1.low:target1.high, secondAnchor=buy?target2.low:target2.high;
  // Mid-price structure -> estimated exit quote, assuming the current spread stays constant.
  // Entry is rounded against the trade; every exit is rounded in the conservative direction.
  const entry=roundCents(buy?q.ask:q.bid,buy);
  const structureSL=roundCents(stopAnchor-direction*(stopBuffer+halfSpread),!buy);
  // Enforce the floor OUTWARD from the planned execution-side entry. Preserve
  // the buffered structure when it is farther away; never pull it inward.
  const floorRisk=roundCents(av*rule.minStopAtr,true);
  if(!Number.isSafeInteger(structureSL)||structureSL<=0||!Number.isSafeInteger(floorRisk)||floorRisk<=0)return fail('INVALID VOLATILITY STOP.');
  const floorSL=entry-direction*floorRisk;
  const sl=buy?Math.min(structureSL,floorSL):Math.max(structureSL,floorSL);
  const tp1=roundCents(firstAnchor-direction*(targetBuffer+halfSpread),!buy);
  const tp2=roundCents(secondAnchor-direction*(targetBuffer+halfSpread),!buy);
  if(![entry,sl,tp1,tp2].every(x=>Number.isSafeInteger(x)&&x>0)) return fail('INVALID STRUCTURE LEVELS AT DISPLAY PRECISION.');
  const risk=direction*(entry-sl), reward1=direction*(tp1-entry), reward2=direction*(tp2-entry);
  const exitNow=buy?q.bid:q.ask;
  if(risk<=0||direction*(exitNow-sl/100)<=0) return fail('STRUCTURE STOP IS AT OR BEYOND THE CURRENT EXIT QUOTE.');
  if(reward1<=0||reward2<=reward1) return fail(`NEAREST ${targetName} IS TOO CLOSE OR TARGETS OVERLAP AFTER SPREAD AND BUFFER.`);
  if(risk<floorRisk) return fail('VOLATILITY STOP FLOOR NOT MET.');
  const ratios=[reward1/risk,reward2/risk];
  // Integer cents let us enforce the exact 1.25 and 1.75 thresholds before display rounding.
  const fails1=4*reward1<5*risk, fails2=4*reward2<7*risk;
  if(fails1||fails2) {
    return fail(`INSUFFICIENT REWARD: TP1 1:${ratios[0].toFixed(3)} / TP2 1:${ratios[1].toFixed(3)}. ${fails1&&fails2?'BOTH TARGETS':fails1?'TP1':'TP2'} BELOW MINIMUM (UNROUNDED). REQUIRED 1:1.25 / 1:1.75. NO TARGETS SKIPPED OR EXTENDED.`,ratios);
  }
  return {action:bias,levels:{entry:entry/100,sl:sl/100,tp1:tp1/100,tp2:tp2/100},ratios,target1Zone:{low:target1.low,high:target1.high},reason:`STOP BEYOND ${stopName}; ${rule.minStopAtr.toFixed(2)} ATR MINIMUM / ${rule.stopBufferAtr.toFixed(2)} ATR STRUCTURE BUFFER. TP1 AND TP2 BEFORE THE NEXT TWO ${targetName} ZONES. BOTH REWARD FILTERS PASSED.`,spread};
}

async function getJson(path, parentSignal) {
  const controller=new AbortController();
  const onAbort=()=>controller.abort();
  if(parentSignal.aborted) controller.abort();
  else parentSignal.addEventListener('abort',onAbort,{once:true});
  const timer=setTimeout(()=>controller.abort(),12000);
  try {
    const response=await fetch(`${API}${path}`,{cache:'no-store',signal:controller.signal,credentials:'omit'});
    if(!response.ok) throw Error(`HTTP ${response.status}`);
    return await response.json();
  } catch(e) {
    if(controller.signal.aborted) throw Error('REQUEST CANCELLED OR TIMED OUT');
    if(e instanceof TypeError) throw Error('NETWORK OR CORS ERROR');
    if(e instanceof SyntaxError) throw Error('INVALID JSON RESPONSE');
    throw e;
  } finally { clearTimeout(timer); parentSignal.removeEventListener('abort',onAbort); }
}
function setSignal(action) { text('signal',action); $('signal').className=action==='BUY'?'buy':action==='SELL'?'sell':'wait'; }
function clearLevels() { for(const id of ['entry','sl','tp1','tp2']) text(id,'--'); }
// Descriptive context does not add votes. The separate V6 structure filter can veto a directional bias.
const CONTEXT_KEYS=['trend','momentum','volatility','structure'];
function contextField(key,value,detail,tone='') {
  text(`${key}-value`,value); text(`${key}-detail`,detail);
  $(`${key}-value`).className=`context-value${tone?' '+tone:''}`;
}
function setContextState(label,tone='') {
  text('context-state',label); $('context-state').className=`tag${tone?' '+tone:''}`;
}
function clearContext(detail='AWAITING CLOSED CANDLES.') {
  for(const key of CONTEXT_KEYS) contextField(key,'--',detail);
  text('coverage','NO ANALYSIS YET.'); text('updated','NOT UPDATED');
}
function resetView() {
  visibleOfficial=null;setConnection('connecting');setValidity();
  text('signal-heading','CURRENT SIGNAL');
  text('scan-status','SCANNING 4 TF');
  clearTimeout(expiryTimer); expiryTimer=null;
  setSignal('WAIT'); text('score','--%'); text('score-label','CONFLUENCE SCORE*'); text('price','--'); text('price-state','FETCHING QUOTE...'); clearLevels();
  text('status','FETCHING MARKET DATA AND CALCULATING INDICATORS...'); setContextState('WAITING FOR DATA'); text('explanation','ANALYZING THE MARKET...'); clearContext();
}
function quoteLabel(q) {
  return `${q.fresh?(q.stream?'LIVE MID QUOTE':'RECENT MID QUOTE'):q.state==='closed'?'MARKET CLOSED / LAST MID QUOTE':'STALE OR UNVERIFIED MID QUOTE'} | BIQUOTE | ${stamp(q.time)}`;
}
function renderQuote(q) { text('price',fmt(q.price)); text('price-state',quoteLabel(q)); setConnection(q.fresh?'fresh':q.state==='closed'?'closed':'stale'); }
function relation(a,b) {return a>b?'ABOVE':a<b?'BELOW':'AT';}
function directionWord(d) {return d>0?'BULLISH':d<0?'BEARISH':'NEUTRAL';}
function directionTone(d) {return d>0?'buy':d<0?'sell':'wait';}
function describeStructure(c) {
  // Confirmed pivots: 2 bars on each side, last 60 closed bars only.
  // For adjacent equal extremes, use the rightmost bar rather than losing the pivot.
  const {highs,lows}=confirmedPivots(c,60);
  if(highs.length<2||lows.length<2) return {value:'UNCONFIRMED',detail:'NEED TWO CONFIRMED SWING HIGHS AND LOWS.',tone:'wait'};
  const h=Math.sign(highs.at(-1).price-highs.at(-2).price), l=Math.sign(lows.at(-1).price-lows.at(-2).price);
  const detail=`${h>0?'HIGHER HIGH':h<0?'LOWER HIGH':'EQUAL HIGH'} / ${l>0?'HIGHER LOW':l<0?'LOWER LOW':'EQUAL LOW'}.`;
  return h>0&&l>0?{value:'BULLISH',detail,tone:'buy'}:h<0&&l<0?{value:'BEARISH',detail,tone:'sell'}:{value:'RANGING / MIXED',detail,tone:'wait'};
}
const TF_LABELS={'1m':'M1','5m':'M5','15m':'M15','30m':'M30','1h':'H1','4h':'H4','1d':'D1'};
function describeVolatility(a,c) {
  // Compare ATR as a percentage of close against its previous 20 readings.
  // The latest reading is excluded from the baseline.
  const baseline=[];
  for(let end=c.length-20;end<c.length;end++) {
    const value=atr(c.slice(0,end))/c[end-1].close;
    if(Number.isFinite(value)&&value>=0) baseline.push(value);
  }
  baseline.sort((x,y)=>x-y);
  const median=baseline.length===20?(baseline[9]+baseline[10])/2:NaN;
  const ratio=positive(median)?(a.av/c.at(-1).close)/median:NaN;
  if(!Number.isFinite(ratio)) return {value:'UNCLASSIFIED',detail:'RECENT ATR BASELINE IS UNAVAILABLE.',tone:'wait'};
  return {value:ratio<0.8?'LOW':ratio>1.25?'HIGH':'NORMAL',detail:`${ratio.toFixed(2)}X RECENT ATR% BASELINE.`,tone:ratio>1.25?'wait':''};
}
function renderAnalysis(a,c,tf) {
  text('score',`${a.score}%`); text('score-label',`${a.total} FACTORS · ${a.threshold}% MIN*`);
  const last=c.at(-1), trend=Math.sign(a.e20-a.e50);
  const sideways=Math.abs(a.e20-a.e50)<=a.av*0.25;
  const trendDetail=`${sideways?'EMA 20/50 CLOSE TOGETHER.':`EMA 20 ${relation(a.e20,a.e50)} EMA 50.`} CLOSE ${relation(last.close,a.e20)} EMA 20${a.e200===null?'.':`; ${relation(last.close,a.e200)} EMA 200.`}`;
  contextField('trend',sideways?'SIDEWAYS / NEUTRAL':directionWord(trend),trendDetail,sideways?'wait':directionTone(trend));
  const rsiDirection=a.rv>=52&&a.rv<=70?1:a.rv<=48&&a.rv>=30?-1:0;
  const macdDirection=Math.sign(a.macd-a.signal), extreme=a.rv>70||a.rv<30;
  let momentum='WEAK / MIXED', momentumTone='wait';
  if(rsiDirection&&rsiDirection===macdDirection) {momentum=`STRONG ${directionWord(rsiDirection)}`;momentumTone=directionTone(rsiDirection);}
  else if(!extreme&&Boolean(rsiDirection)!==Boolean(macdDirection)) {const d=rsiDirection||macdDirection;momentum=`MODERATE ${directionWord(d)}`;momentumTone=directionTone(d);}
  const rsiLabel=a.rv>70?'OVERBOUGHT':a.rv<30?'OVERSOLD':directionWord(rsiDirection);
  contextField('momentum',momentum,`RSI ${a.rv.toFixed(1)} (${rsiLabel}). MACD ${directionWord(macdDirection)}.`,momentumTone);
  const vol=describeVolatility(a,c); contextField('volatility',vol.value,vol.detail,vol.tone);
  const structure=describeStructure(c); contextField('structure',structure.value,`${structure.detail} LAST CANDLE: ${a.candle.replace(' CANDLE','')}.`,structure.tone);
  text('coverage',`${a.bull} BULLISH / ${a.bear} BEARISH / ${a.neutral} NEUTRAL. ${a.total}/6 VOTES AVAILABLE.${a.e200===null?` EMA 200 NOT AVAILABLE (${c.length}/200 BARS).`:''} CONTEXT LABELS DO NOT ADD VOTES.`);
  text('updated',`${c.length} CLOSED BARS | LAST CLOSE ${stamp(last.time+INTERVALS[tf])}`);
}
// Evaluate independently using the unchanged V8 math, on each timeframe's own candles.
function evaluateFrame(tf,c,q,now=Date.now(),asset,context) {
  if(!ENTRY_TFS.includes(tf)||c.length<60)return null;
  const last=c.at(-1),a=analyze(c,tf),age=now-(last.time+INTERVALS[tf]);
  const block=!q?'QUOTE UNAVAILABLE':!q.fresh||now>=q.validUntil?(q.state==='closed'?'MARKET CLOSED':'QUOTE STALE OR UNVERIFIED'):age<0||age>INTERVALS[tf]*2?'LATEST CLOSED CANDLE IS TOO OLD':null;
  const reference=block?last.close:positive(q.bid)&&positive(q.ask)?(q.bid+q.ask)/2:q.price;
  const baseSetup=!block&&a.bias!=='WAIT'?evaluateSetup(a.bias,q,a.av,findStructureLevels(c,reference,a.av),asset):null;
  const setup=applyIntradayFilters(asset,tf,baseSetup,q,a.av,context);
  return {tf,c,a,block,setup,action:setup?.action??'WAIT',expiresAt:block?0:Math.min(q.validUntil,last.time+3*INTERVALS[tf],setup?.contextExpiresAt??Infinity)};
}
// One visible setup. Rank only signals that have independently passed all existing gates.
// Preference from a push notification applies once, and only if that timeframe still qualifies.
// Freeze a candidate's entry/SL/TPs until its original validity window ends.
// Persist the record identity across reloads; no re-chasing within the same candle.
const LOCK_KEY='obs-entry-locks-v12';
const intel=window.obsIntelligence;
let entryLocks={};try{const v=JSON.parse(localStorage.getItem(LOCK_KEY)||'{}');if(v&&typeof v==='object'&&!Array.isArray(v))entryLocks=v;}catch{}
const terminalEntry=s=>['PRICE_MOVED','INVALIDATED','TARGET_REACHED','EXPIRED'].includes(s);
function saveLocks(){const cutoff=Date.now()-2*86400000;entryLocks=Object.fromEntries(Object.entries(entryLocks).filter(([id,x])=>intel.validId(id)&&x?.created>=cutoff).sort((a,b)=>b[1].created-a[1].created).slice(0,96));try{localStorage.setItem(LOCK_KEY,JSON.stringify(entryLocks));}catch{}}
function validRecord(s,id){return s&&s.id===id&&['BUY','SELL'].includes(s.action)&&[s.entry,s.sl,s.tp1,s.tp2,s.rr1,s.rr2,s.entry_expires,s.created].every(positive)&&Number.isFinite(s.extra_cost)&&s.extra_cost>=0&&['ACTIVE','UNVERIFIED','INVALIDATED','PRICE_MOVED','TARGET_REACHED','EXPIRED'].includes(s.entry_state);}
function setValidity(state=''){const node=$('signal-validity');node.hidden=!state;node.dataset.state=state;node.textContent=state.replaceAll('_',' ');}
function protectFrames(asset,q,frames,context,preference){
  const now=Date.now();
  for(const r of frames){
    const candle=r.c.at(-1).time,prefix=`${asset}|${r.tf}|${candle}|`;
    if(r.block||!context?.ready)continue;
    if(r.action==='WAIT'){
      const existing=Object.entries(entryLocks).filter(([id,old])=>id.startsWith(prefix)&&validRecord(old,id));
      for(const [id,old] of existing){
        if(!terminalEntry(old.entry_state)){
          const v=intel.entryValidity(old,q,now);old.entry_state=v.state==='ACTIVE'?'INVALIDATED':v.state;
          r.validity=old.entry_state;r.validityReason=v.state==='ACTIVE'?'ORIGINAL SETUP NO LONGER PASSES THE SIGNAL FILTERS.':v.reason;
        }else {r.validity=old.entry_state;r.validityReason='ORIGINAL SETUP IS NO LONGER ACTIONABLE.';}
      }
      if(r.validity)r.setup={...r.setup,action:'WAIT',levels:null,reason:r.validityReason};
      continue;
    }
    const id=intel.recordId(asset,r.tf,candle,r.action),l=r.setup.levels;
    const cloud=preference?.sid===id?preference.cloudRecord:window.obsDashboard.record(id);
    const old=validRecord(entryLocks[id],id)?entryLocks[id]:null;
    let original;
    if(validRecord(cloud,id)){
      original={...cloud,source:'CLOUD'};
      if(cloud.outcome==='UNVERIFIED'&&!terminalEntry(original.entry_state))original.entry_state='INVALIDATED';
      if(old?.source==='CLOUD'&&terminalEntry(old.entry_state)&&!terminalEntry(original.entry_state))original.entry_state=old.entry_state;
    }else if(old){original=old;}
    else original={id,asset,tf:r.tf,action:r.action,candle,score:r.a.score,entry:l.entry,sl:l.sl,tp1:l.tp1,tp2:l.tp2,rr1:r.setup.ratios[0],rr2:r.setup.ratios[1],extra_cost:r.setup.extraCost||0,created:now,entry_expires:r.expiresAt,entry_state:'ACTIVE',source:'LOCAL'};
    let v=intel.entryValidity(original,q,now);
    if(v.state==='ACTIVE'&&now>=r.expiresAt)v={state:'EXPIRED',reason:'QUOTE OR CANDLE CONTEXT EXPIRED.'};
    // The underlying V11 strategy must still pass. Do not keep fixed levels if
    // recalculated structural targets/stop have materially changed.
    const tolerance=Math.max(.02,Math.abs(original.entry-original.sl)*.10);
    if(v.state==='ACTIVE'&&['sl','tp1','tp2'].some(k=>Math.abs(l[k]-original[k])>tolerance+1e-8))v={state:'INVALIDATED',reason:'ORIGINAL STRUCTURE LEVELS HAVE CHANGED. NEW SETUP REQUIRED.'};
    original.entry_state=v.state;entryLocks[id]=original;r.validity=v.state;r.validityReason=v.reason;r.original=original;
    if(v.state!=='ACTIVE'){r.action='WAIT';r.setup={...r.setup,action:'WAIT',levels:null,reason:v.reason};continue;}
    r.expiresAt=Math.min(r.expiresAt,original.entry_expires);
    r.liveRatios=v.ratios;
    r.setup={...r.setup,levels:{entry:original.entry,sl:original.sl,tp1:original.tp1,tp2:original.tp2},ratios:[original.rr1,original.rr2]};
  }
  saveLocks();
}
function advisoryWarnings(r,frames,context){
  const notes=[],news=window.obsNewsContext?.();
  if(news?.fresh&&news.imminent.length){const e=news.imminent[0];notes.push(`HIGH-IMPACT NEWS IN ${Math.max(1,Math.ceil((e.time-Date.now())/60000))} MIN: ${e.name}.`);}
  else if(!news?.fresh)notes.push('NEWS CALENDAR NOT VERIFIED.');
  if(r&&r.action!=='WAIT'){
    const opposite=r.action==='BUY'?'SELL':'BUY',d=r.action==='BUY'?1:-1;
    const conflicts=frames.filter(x=>!x.block&&x.action===opposite).map(x=>TF_LABELS[x.tf]);
    if(conflicts.length)notes.push(`TIMEFRAME CONFLICT: ${conflicts.join(', ')} ${opposite}.`);
    const higher=context?.items?.filter(x=>x.direction===-d).map(x=>TF_LABELS[x.tf])||[];
    if(higher.length)notes.push(`${higher.join(' / ')} DIRECTION OPPOSES THIS SETUP.`);
  }
  return notes.length?' CAUTION: '+notes.join(' '):'';
}
function chooseFrame(frames,preferred=null){
  const valid=frames.filter(r=>!r.block&&r.action!=='WAIT');
  valid.sort((a,b)=>b.a.score-a.a.score||b.setup.ratios[0]-a.setup.ratios[0]||b.setup.ratios[1]-a.setup.ratios[1]||b.setup.alignment-a.setup.alignment||INTERVALS[b.tf]-INTERVALS[a.tf]);
  if(valid.length)return valid.find(r=>r.tf===preferred)??valid[0];
  // Display one clearly labeled timeframe's context when there is no qualifying trade.
  return [...frames].sort((a,b)=>Number(!!a.block)-Number(!!b.block)||Number(!!b.validity)-Number(!!a.validity)||b.a.score-a.a.score||INTERVALS[b.tf]-INTERVALS[a.tf])[0]??null;
}
async function loadFrame(asset,tf,signal){
  const key=asset+'|'+tf,now=Date.now(),step=INTERVALS[tf],bucket=Math.floor((now-BOUNDARY_DELAY)/step);
  const old=candleCache.get(key);
  if(old&&old.bucket===bucket&&now<old.retryAt)return old.c;
  try{
    const c=parseBars(await getJson(`/${asset}/ohlc?interval=${tf}&limit=300`,signal),asset,tf);
    if(signal.aborted)throw Error('REQUEST CANCELLED');
    const last=c.at(-1),expectedClose=bucket*step;
    // Reuse valid candles until the next boundary; retry missing or late closed bars.
    const retryAt=c.length<60||!last||last.time+step<expectedClose?Date.now()+(previousMarketState.get(asset)==='closed'?300000:POLL_MS):Infinity;
    candleCache.set(key,{bucket,c,retryAt});return c;
  }catch(e){if(!signal.aborted)candleCache.delete(key);throw e;}
}
function scheduleExpiry(q,r){
  clearTimeout(expiryTimer); expiryTimer=null;
  if(!q?.fresh)return;
  const deadline=Math.min(q.validUntil,r&&!r.block?r.expiresAt:Infinity);
  expiryTimer=setTimeout(()=>{
    const expired=Date.now()>=q.validUntil;
    if(expired){q.fresh=false;renderQuote(q);}
    setSignal('WAIT');clearLevels();if(r?.validity==='ACTIVE')setValidity('EXPIRED');setContextState(r?'HISTORICAL':'UNAVAILABLE','wait');
    text('status',`${expired?'QUOTE':'CANDLE ANALYSIS'} EXPIRED. AUTOMATIC REFRESH REQUIRED.`);
    text('explanation','WAIT: THE LAST ANALYSIS IS HISTORICAL. FRESH QUOTE AND CANDLE DATA ARE REQUIRED.');
    text('scan-status','REFRESH REQUIRED');
  },Math.max(0,deadline-Date.now())+25);
}
function paintScan(asset,q,frames,preferred,context){
  visibleOfficial=null;clearTimeout(expiryTimer);expiryTimer=null;
  // Notification opens the alerted timeframe first, not an unrelated higher-ranked setup.
  // Its prices are always recalculated from fresh data; no notification prices are reused.
  const r=preferred?frames.find(frame=>frame.tf===preferred.tf)??null:chooseFrame(frames),count=frames.filter(x=>!x.block).length;
  const alertExpired=preferred?.expiresAt!=null&&Date.now()>=preferred.expiresAt;
  const alertChanged=!!(preferred&&r&&r.action!=='WAIT'&&((preferred.action&&r.action!==preferred.action)||(preferred.candle!=null&&r.c.at(-1).time!==preferred.candle)));
  const wrongRecord=!!(preferred?.sid&&r&&preferred.sid!==intel.recordId(asset,r.tf,r.c.at(-1).time,r.original?.action??r.action));
  const alertUnavailable=!!(preferred&&(!r||r.block||r.action==='WAIT'||alertExpired||alertChanged||wrongRecord||preferred.sid&&!preferred.cloudRecord));
  text('scan-status',q?.state==='closed'?'MARKET CLOSED':!q?.fresh?'QUOTE UNAVAILABLE':`${count}/4 TF CHECKED`);
  if(q)renderQuote(q);else{setConnection('error');text('price',r?fmt(r.c.at(-1).close):'--');text('price-state',r?`HISTORICAL CANDLE CLOSE ONLY | ${stamp(r.c.at(-1).time+INTERVALS[r.tf])}`:'QUOTE UNAVAILABLE');}
  clearLevels();setSignal('WAIT');setValidity();
  text('signal-heading',r||preferred?`CURRENT SIGNAL · ${TF_LABELS[r?.tf??preferred.tf]}`:'CURRENT SIGNAL');
  if(!r){
    text('score','--%');text('score-label','CONFLUENCE SCORE*');clearContext('INSUFFICIENT VALID DATA.');setContextState('UNAVAILABLE','wait');
    text('status',preferred?'ALERT NOT VERIFIED. AUTOMATIC SCANNER WILL RETRY.':'ANALYSIS UNAVAILABLE. AUTOMATIC SCANNER WILL RETRY.');text('explanation',preferred?'WAIT: FRESH DATA FOR THE ALERTED TIMEFRAME IS UNAVAILABLE. NO ACTIVE ENTRY, STOP OR TARGETS.':'WAIT: NO TIMEFRAME HAS ENOUGH VALID CLOSED CANDLES.');
    scheduleExpiry(q,null);return;
  }
  const {a,c,tf,block,setup,action}=r;
  renderAnalysis(a,c,tf);setSignal(action);setValidity(r.validity||'');setContextState(block?'HISTORICAL':'RECENT DATA',block?'wait':'');
  if(alertUnavailable){
    setSignal('WAIT');clearLevels();setValidity(alertExpired?'EXPIRED':r.validity&&r.validity!=='ACTIVE'?r.validity:'UNVERIFIED');
    text('status','ALERT NO LONGER VERIFIED. AUTOMATIC SCANNING CONTINUES.');
    const reason=alertExpired?'THE ORIGINAL ALERT EXPIRED.':(wrongRecord||preferred.sid&&!preferred.cloudRecord)?'THE ORIGINAL CLOUD SIGNAL RECORD COULD NOT BE VERIFIED.':r.validityReason&&r.validity!=='ACTIVE'?r.validityReason:alertChanged?'THE ORIGINAL ALERT DIRECTION OR CANDLE HAS CHANGED.':block?`${block}.`:setup?.reason||'THE ALERTED TIMEFRAME NO LONGER PASSES ALL SIGNAL FILTERS.';
    text('explanation',`WAIT: ${TF_LABELS[tf]} ${reason} NO ACTIVE ENTRY, STOP OR TARGETS FOR THIS ALERT.`);
  }else if(block){text('status',`${block}. HISTORICAL ANALYSIS ONLY.`);text('explanation',`WAIT: ${block}. ${TF_LABELS[tf]} CONTEXT BELOW IS HISTORICAL ONLY. NO ACTIVE ENTRY, STOP OR TARGETS.`);}
  else if(action==='WAIT'){
    text('status',r.validity&&r.validity!=='ACTIVE'?`${r.validity.replaceAll('_',' ')}. NO ACTIVE ENTRY.`:!context?.ready?'HIGHER-TIMEFRAME CONTEXT UNAVAILABLE. AUTOMATIC RETRY.':count===4?'NO QUALIFIED SIGNAL ACROSS 4 TIMEFRAMES.':'NO QUALIFIED SIGNAL IN AVAILABLE TIMEFRAMES. SCAN INCOMPLETE.');
    text('explanation',setup?`WAIT: ${TF_LABELS[tf]} ${a.bias} BIAS WITH ${a.score}% CONFLUENCE. ${setup.reason}`:a.score<a.threshold?`WAIT: ${TF_LABELS[tf]} FACTORS DO NOT MEET THE ${a.threshold}% AGREEMENT RULE. NO TRADE SIGNAL.`:`WAIT: ${TF_LABELS[tf]} DOES NOT MEET ALL REQUIRED VOTE AND VOLATILITY CONDITIONS. NO TRADE SIGNAL.`);
    if(count===4&&context?.ready)lastDisplayed.delete(asset);
  }else{
    for(const [key,value] of Object.entries(setup.levels))text(key,fmt(value));
    text('status','CONFLUENCE, STRUCTURE AND SPREAD FILTERS PASSED. ORIGINAL LEVELS LOCKED. VERIFY YOUR BROKER PRICE.');
    text('explanation',`${action}: ${action==='BUY'?a.bull:a.bear} OF ${a.total} FACTORS AGREE. ${setup.reason} ${TF_LABELS[tf]} STRUCTURE. ENTRY USES THE FEED ${action==='BUY'?'ASK':'BID'}; FEED SPREAD ${fmt(setup.spread)}. ESTIMATED RISK-TO-REWARD (${setup.extraCost>0?'CONFIGURED EXTRA COST INCLUDED':'FEED SPREAD INCLUDED'}): TP1 1:${setup.ratios[0].toFixed(2)} / TP2 1:${setup.ratios[1].toFixed(2)}. ${r.liveRatios?`LIVE ENTRY RR: 1:${r.liveRatios[0].toFixed(2)} / 1:${r.liveRatios[1].toFixed(2)}.`:''}`);
    const key=tf+'|'+action;
    if(lastDisplayed.get(asset)!==key){saveHistory(asset,tf,action,a.score,r.original?.entry??q.price,c.at(-1).time,r.original);lastDisplayed.set(asset,key);}
  }
  if(!alertUnavailable&&action!=='WAIT'&&!block&&r.original)text('explanation',$('explanation').textContent+(r.original.source==='CLOUD'?' CLOUD TRACKED SETUP.':' LOCAL SCAN; NOT A CONFIRMED CLOUD TRACKING RECORD.'));
  const warnings=advisoryWarnings(r,frames,context);if(warnings)text('explanation',$('explanation').textContent+warnings);
  scheduleExpiry(q,r);
}
// The cloud owns every official signal. Local candles are context only; no new local history.
function paintOfficial(asset,q,frames,preferred,context){
 const r=window.obsDashboard.actionable(asset,q,preferred);
 if(!r||streamInvalid.has(r.id))return false;
 visibleOfficial=r;const frame=frames.find(x=>x.tf===r.tf);clearTimeout(expiryTimer);expiryTimer=null;
 if(frame)renderAnalysis(frame.a,frame.c,frame.tf);else clearContext('LOCAL INDICATOR CONTEXT UNAVAILABLE. CLOUD SIGNAL VERIFIED.');
 renderQuote(q);text('scan-status',`${frames.filter(x=>!x.block).length}/4 TF CHECKED`);text('signal-heading',`CURRENT SIGNAL · ${TF_LABELS[r.tf]}`);setSignal(r.action);setValidity('ACTIVE');setContextState('CLOUD TRACKED','');text('score',`${r.score}%`);text('score-label',`${r.strategy||'LEGACY TREND'} · ${minAgreement(r.tf)}% MIN*`);
 for(const k of ['entry','sl','tp1','tp2'])text(k,fmt(r[k]));
 const v=intel.entryValidity(r,q,Date.now());text('status',`${r.strategy||'LEGACY TREND'} · ${r.regime||'UNKNOWN'} · ORIGINAL LEVELS LOCKED.`);
 text('explanation',`${r.action}: ${r.strategy||'LEGACY TREND'} · ${r.score}% RULE AGREEMENT. ${r.evidence||''} ${TF_LABELS[r.tf]} STRUCTURAL STOP AND TWO TARGETS. ORIGINAL RR: TP1 1:${r.rr1.toFixed(2)} / TP2 1:${r.rr2.toFixed(2)}. ${v.ratios?'LIVE FEED RR: 1:'+v.ratios[0].toFixed(2)+' / 1:'+v.ratios[1].toFixed(2)+'. ':''}TRACKED IN CLOUD HISTORY. LOCAL INDICATORS BELOW ARE CURRENT CONTEXT, NOT A SECOND SIGNAL.`+advisoryWarnings({...frame,action:r.action},frames,context));
 scheduleExpiry(q,{expiresAt:r.entry_expires,validity:'ACTIVE'});return true;
}
async function scanSelected(reset=false){
  const asset=$('asset').value;
  if(!['XAUUSD'].includes(asset)||!signalVisible())return;
  if(activeRequest&&!reset)return;
  clearTimeout(scanTimer);scanTimer=null;
  const id=++requestId;
  if(activeRequest)activeRequest.abort();
  const controller=new AbortController();activeRequest=controller;
  const current=()=>id===requestId&&!controller.signal.aborted&&signalVisible();
  if(reset)resetView();
  try{
    const launchPreference=preferredAlert;
    const alertRecord=launchPreference?.sid?window.obsDashboard.refresh({signalId:launchPreference.sid}):Promise.resolve(null);
    // Fetch the quote once. Candle requests use bounded concurrency and reuse closed bars.
    const quote=getJson(`/${asset}?allowStale=true`,controller.signal).then(raw=>{const q=parseQuote(raw,asset);if(current()){restQuotes.set(asset,q);restCheckedAt.set(asset,Date.now());if(reset)renderQuote(preferLive(asset,q));}return q;}).catch(()=>null);
    const results=[];
    for(let i=0;i<SCAN_TFS.length;i+=3){
      const batch=SCAN_TFS.slice(i,i+3);
      const settled=await Promise.allSettled(batch.map(tf=>loadFrame(asset,tf,controller.signal)));
      if(!current())return;
      for(let j=0;j<batch.length;j++)if(settled[j].status==='fulfilled')results.push([batch[j],settled[j].value]);
    }
    const rawQuote=await quote;if(!current())return;const q=rawQuote?preferLive(asset,rawQuote):null;
    const now=Date.now();if(q&&now>=q.validUntil)q.fresh=false;
    if(q){if(previousMarketState.get(asset)==='closed'&&q.fresh){for(const tf of SCAN_TFS)candleCache.delete(asset+'|'+tf);}previousMarketState.set(asset,q.state);}
    const context=higherContext(new Map(results),q,now);
    const frames=[];for(const [tf,c] of results){try{const r=evaluateFrame(tf,c,q,now,asset,context);if(r)frames.push(r);}catch{/* One failed entry timeframe cannot block the others. */}}
    const response=await alertRecord;if(!current())return;
    const preference=preferredAlert;preferredAlert=null;
    if(preference?.sid)preference.cloudRecord=response?.signal?.id===preference.sid?response.signal:null;
    if(paintOfficial(asset,q,frames,preference,context))return;
    // Never promote a locally generated setup into official history or execution.
    const localCandidate=frames.some(x=>!x.block&&x.action!=='WAIT');
    for(const f of frames)if(f.action!=='WAIT'){f.action='WAIT';f.setup={...f.setup,action:'WAIT',levels:null,reason:'LOCAL ANALYSIS ONLY. NO CONFIRMED ACTIVE CLOUD RECORD.'};}
    paintScan(asset,q,frames,preference,context);
    if(!window.obsDashboard.cloudHealthy()){text('status','LOCAL ANALYSIS ONLY · CLOUD UNAVAILABLE OR SCANNER OVERDUE.');text('explanation','WAIT: NO VERIFIED CLOUD SIGNAL. INDICATORS BELOW ARE LOCAL MARKET CONTEXT ONLY. NO OFFICIAL ENTRY OR TARGETS.');}
    else if(!preference){const detail=window.obsDashboard.diagnostics(asset);text('status','NO ACTIONABLE OFFICIAL CLOUD SIGNAL.');text('explanation',detail?'WAIT: '+detail+' · LOCAL INDICATORS BELOW ARE CONTEXT ONLY.':'WAIT: SIX CLOUD ENGINES ARE EVALUATING THE MARKET. NO VERIFIED ACTIVE SIGNAL.');}
  }catch(e){if(current()){resetView();setConnection('error');text('status','SCAN ERROR. AUTOMATIC RETRY.');text('explanation','WAIT: NO VERIFIED SIGNAL.');}}
  finally{if(id===requestId){activeRequest=null;if(signalVisible())scanTimer=setTimeout(()=>scanSelected(),previousMarketState.get(asset)==='closed'?30000:POLL_MS);}}
}
function readHistory() {
  try { const h=JSON.parse(localStorage.getItem(HISTORY_KEY)||'[]'); return Array.isArray(h)?h:[]; } catch {return [];}
}
const HISTORY_VIEW_KEY='obs-history-view-v131';
const historyOpenStates=new Set(['IN_PROGRESS','TP1_HIT','IN_PROGRESS_GAP','TP1_HIT_GAP']);
function loadHistoryView(){try{const x=JSON.parse(localStorage.getItem(HISTORY_VIEW_KEY)||'{}');return {cutoff:Number.isFinite(x.cutoff)?x.cutoff:0,localCutoff:Number.isFinite(x.localCutoff)?x.localCutoff:0,hidden:Array.isArray(x.hidden)?x.hidden.filter(intel.validId):[],open:x.open!==false};}catch{return {cutoff:0,localCutoff:0,hidden:[],open:true};}}
let historyView=loadHistoryView();const expandedHistory=new Set();
function writeHistoryView(){try{localStorage.setItem(HISTORY_VIEW_KEY,JSON.stringify(historyView));return true;}catch{return false;}}
const historyId=x=>x.id||intel.recordId(x.asset,x.tf,x.candle,x.action);
const isTracking=x=>x.cloud&&historyOpenStates.has(x.outcome);
function saveHistory(asset,tf,action,score,price,candle,original) {
  const id=intel.recordId(asset,tf,candle,action);if(candle<=historyView.localCutoff||historyView.hidden.includes(id))return;
  const h=readHistory();if(h.some(x=>x.asset===asset&&x.tf===tf&&x.action===action&&x.candle===candle))return;
  h.unshift({asset,tf,action,score,price,candle,version:13.1,created:Date.now(),time:new Date().toLocaleString(),...(original?{entry:original.entry,sl:original.sl,tp1:original.tp1,tp2:original.tp2,rr1:original.rr1,rr2:original.rr2}:{})});
  try {localStorage.setItem(HISTORY_KEY,JSON.stringify(h.slice(0,30)));}catch {/* Storage may be disabled. */}
  renderHistory();
}
function duration(x){const end=x.finished||(isTracking(x)?Date.now():null);if(!Number.isFinite(x.created)||!Number.isFinite(end)||end<x.created)return '—';const m=Math.floor((end-x.created)/60000);return m>=1440?`${Math.floor(m/1440)}D ${Math.floor(m%1440/60)}H ${m%60} MIN`:m>=60?`${Math.floor(m/60)}H ${m%60} MIN`:`${m} MIN`;}
function renderHistory() {
  const local=readHistory().filter(x=>x&&isAsset(x.asset)&&ENTRY_TFS.includes(x.tf)&&['BUY','SELL'].includes(x.action)&&Number.isFinite(x.score)&&positive(x.price));
  const fresh=window.obsDashboard.fresh(),cloud=fresh?window.obsDashboard.history():[];
  const root=$('history');root.replaceChildren();
  $('history-source').hidden=fresh;text('history-source',fresh?'':'CLOUD HISTORY UNAVAILABLE.');
  $('clear-history').disabled=!fresh;
  const known=new Set(cloud.map(x=>x.id)),hidden=new Set(historyView.hidden);
  const all=cloud.map(x=>({...x,cloud:true,price:x.entry,time:stamp(x.created)}));
  const legacy=local.filter(x=>!known.has(historyId(x))&&!hidden.has(historyId(x))&&x.candle>historyView.localCutoff);
  const visible=all.filter(x=>isTracking(x)||(!hidden.has(historyId(x))&&(x.cloud?(x.finished||x.created)>historyView.cutoff:x.candle>historyView.localCutoff)));
  // Strict newest-first window, including active signals; tracking is independent of display.
  const rows=visible.sort((a,b)=>b.created-a.created||historyId(a).localeCompare(historyId(b)));
  $('more-signals').hidden=!window.obsDashboard.historyHasMore();
  text('signal-history-count',fresh?`SHOWING ${rows.length} RECENT SIGNAL${rows.length===1?'':'S'} · ${window.obsDashboard.activeCount()} ACTIVE TRACKED${window.obsDashboard.historyLimit()>=500?' · 500 RECORD VIEW LIMIT':''}`:'');
  if(!rows.length){const p=document.createElement('p');p.className='muted';p.textContent=fresh?'NO OFFICIAL CLOUD SIGNALS TO DISPLAY.':'CLOUD RECORDS UNAVAILABLE.';root.append(p);}
  const labels={IN_PROGRESS:'IN PROGRESS',TP1_HIT:'TP1 HIT · TRACKING',TP2_HIT:'TP2 HIT',SL_HIT:'SL HIT',TP1_THEN_SL:'TP1 THEN SL',IN_PROGRESS_GAP:'TRACKING · DATA GAP',TP1_HIT_GAP:'TP1 OBSERVED · DATA GAP',TP1_ONLY:'UNVERIFIED',EXPIRED:'UNVERIFIED',UNVERIFIED:'UNVERIFIED'};
  for(const x of rows){
    const id=historyId(x),div=document.createElement('details');div.className='history-item';div.open=expandedHistory.has(id);
    div.addEventListener('toggle',()=>{if(!div.isConnected)return;if(div.open)expandedHistory.add(id);else expandedHistory.delete(id);});
    const summary=document.createElement('summary'),left=document.createElement('span'),right=document.createElement('span'),small=document.createElement('small'),strong=document.createElement('strong'),outcome=document.createElement('small');
    left.append(`${x.asset} / ${TF_LABELS[x.tf]||x.tf.toUpperCase()} · ${x.strategy||'LEGACY TREND'}`,document.createElement('br'));small.textContent=String(x.time??'');left.append(small);
    strong.className=x.action.toLowerCase();strong.textContent=`${x.action} ${x.score}%`;
    const overdue=isTracking(x)&&Date.now()-x.last_quote>intel.TRACK_RULES.maxGap;
    const state=x.cloud?x.outcome:'LOCAL';outcome.className='history-outcome';outcome.dataset.state=state;outcome.textContent=x.cloud?(overdue&&['IN_PROGRESS','TP1_HIT'].includes(state)?'TRACKING · SAMPLES OVERDUE':labels[state]||'UNVERIFIED'):'NOT TRACKED';if(x.cloud)outcome.title=x.reason||'';
    right.append(strong,document.createElement('br'),fmt(x.price),outcome);summary.append(left,right);div.append(summary);
    const grid=document.createElement('dl');grid.className='history-detail-grid';
    for(const [label,value] of [['STRATEGY',x.strategy||'LEGACY TREND'],['REGIME',x.regime||'UNKNOWN'],['ENTRY',x.entry??x.price],['STOP LOSS',x.sl],['TAKE PROFIT 1',x.tp1],['TAKE PROFIT 2',x.tp2],['TP1 R:R',positive(x.rr1)?'1:'+x.rr1.toFixed(2):'—'],['TP2 R:R',positive(x.rr2)?'1:'+x.rr2.toFixed(2):'—'],['SIGNAL DURATION',duration(x)],['OUTCOME',outcome.textContent],['TP1 OBSERVED',x.tp1_at?stamp(x.tp1_at):'—'],['FINAL OBSERVATION',x.finished?stamp(x.finished):'—']]){const cell=document.createElement('div'),dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=typeof value==='number'&&positive(value)?fmt(value):typeof value==='string'?value:'—';cell.append(dt,dd);grid.append(cell);}
    div.append(grid);if(x.evidence){const note=document.createElement('p');note.className='muted';note.textContent=x.evidence;div.append(note);}if(x.reason){const note=document.createElement('p');note.className='muted';note.textContent=x.reason;div.append(note);}
    if(!isTracking(x)){const hide=document.createElement('button');hide.type='button';hide.className='text-button history-hide';hide.textContent='HIDE SIGNAL';hide.addEventListener('click',()=>{if(!intel.validId(id))return;historyView.hidden=[...new Set([...historyView.hidden,id])];expandedHistory.delete(id);writeHistoryView();renderHistory();});div.append(hide);}
    root.append(div);
  }
  if(legacy.length){const archive=document.createElement('details');archive.className='history-item';const title=document.createElement('summary');title.textContent=`LEGACY LOCAL ANALYSIS (${legacy.length}) · NOT COUNTED`;archive.append(title);for(const x of legacy){const row=document.createElement('p');row.className='muted';row.textContent=`${x.asset} ${TF_LABELS[x.tf]} ${x.action} · ${x.time||''} · ${fmt(x.price)} · NOT TRACKED`;archive.append(row);}root.append(archive);}
}
window.addEventListener('obs-dashboard',()=>{renderHistory();if(!activeRequest&&!document.hidden)scanSelected();});
$('more-signals').addEventListener('click',async()=>{const b=$('more-signals');if(b.disabled)return;b.disabled=true;try{await window.obsDashboard.moreHistory();}finally{b.disabled=false;}});
$('history-panel').open=historyView.open;
$('history-panel').addEventListener('toggle',()=>{historyView.open=$('history-panel').open;writeHistoryView();});
$('clear-history').addEventListener('click',()=>{
  const fresh=window.obsDashboard.fresh();if(!fresh)return;
  if(fresh)historyView.cutoff=Math.max(historyView.cutoff,window.obsDashboard.serverTime());
  historyView.localCutoff=Date.now();expandedHistory.clear();writeHistoryView();renderHistory();
});
// Explicit notification navigation takes priority over the last manually selected asset.
const launchUrl=new URL(location.href),launchParams=launchUrl.searchParams;
const launchAsset=launchParams.get('asset'),launchTf=launchParams.get('tf');
$('asset').value=isAsset(launchAsset)?launchAsset:rememberedAsset();
rememberAsset($('asset').value);
if(isAsset(launchAsset)&&ENTRY_TFS.includes(launchTf)){
  const action=launchParams.get('action');
  const integerParam=key=>{const value=launchParams.get(key);return value&&/^\d{1,16}$/.test(value)&&Number.isSafeInteger(Number(value))?Number(value):null;};
  const sid=launchParams.get('sid');
  preferredAlert={tf:launchTf,action:['BUY','SELL'].includes(action)?action:null,candle:integerParam('candle'),expiresAt:integerParam('expires'),sid:intel.validId(sid)&&sid.startsWith(launchAsset+'|'+launchTf+'|')?sid:null};
}
// Consume the deep link once so a later reload cannot override the remembered asset.
if(['asset','tf','action','candle','expires','sid'].some(k=>launchParams.has(k))){
  for(const k of ['asset','tf','action','candle','expires','sid'])launchParams.delete(k);
  try{window.history.replaceState(window.history.state,'',launchUrl.href);}catch{}
}
// Refresh the existing session label; extras.js has already attached its change listener.
$('asset').dispatchEvent(new Event('change'));
$('asset').addEventListener('change',()=>{rememberAsset($('asset').value);preferredAlert=null;scanSelected(true);});
document.addEventListener('visibilitychange',()=>{
  if(document.hidden){++requestId;activeRequest?.abort();activeRequest=null;clearTimeout(scanTimer);clearTimeout(expiryTimer);scanTimer=expiryTimer=null;}
  else scanSelected(true);
});
window.addEventListener('online',()=>{syncStream();scanSelected(true);});
function tabVisibility(){syncStream();if(!signalVisible()){++requestId;activeRequest?.abort();activeRequest=null;clearTimeout(scanTimer);clearTimeout(expiryTimer);scanTimer=expiryTimer=null;visibleOfficial=null;}else if(!activeRequest)scanSelected(true);}
window.addEventListener('onyx-view-change',tabVisibility);document.addEventListener('visibilitychange',syncStream);window.addEventListener('pagehide',stopStream);
renderHistory();syncStream();scanSelected(true);
if('serviceWorker' in navigator) {
  window.addEventListener('load',()=>navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).then(r=>r.update()).catch(()=>{}));
}
