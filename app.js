'use strict';
const $ = id => document.getElementById(id);
const API = 'https://biquote.io/api';
const INTERVALS = {'1m':60000,'5m':300000,'15m':900000,'30m':1800000,'1h':3600000,'4h':14400000,'1d':86400000};
const MAX_QUOTE_AGE = 300000;
const HISTORY_KEY = 'obs-history';
// Conservative, uncalibrated setup rules. Ratios use the displayed execution-side levels.
const STRUCTURE_RULES=Object.freeze({lookback:120,pivotBars:2,zoneAtr:.25,stopBufferAtr:.20,targetBufferAtr:.10,minStopAtr:.50,minRR1:1.50,minRR2:2.50});
let requestId = 0, activeRequest = null, expiryTimer = null;
const fmt = n => Number.isFinite(n) ? n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}) : '--';
const num = n => (n === null || n === undefined || n === '' || typeof n === 'boolean') ? NaN : Number(n);
const positive = n => Number.isFinite(n) && n > 0;
const stamp = t => Number.isFinite(t) ? new Date(t).toLocaleString('en-US',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}) : 'UNKNOWN TIME';
const text = (id, value) => { $(id).textContent = value; };

// The provider sends mid/bid/ask, not a meaningful CFD last-trade price.
function parseQuote(raw, asset, now = Date.now()) {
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
function analyze(c) {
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
  const strong=score>=90&&Math.abs(bull-bear)>=4&&total>=5&&positive(av);
  const bias=strong?(bull>bear?'BUY':'SELL'):'WAIT';
  return {score,bias,bull,bear,neutral,total,rv,av,e20,e50,e200,macd,signal,candle,why,strong};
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
function evaluateSetup(bias,q,av,structure) {
  const fail=(reason,ratios=null)=>({action:'WAIT',levels:null,reason,ratios});
  if(bias!=='BUY'&&bias!=='SELL') return fail('NO HIGH-CONFLUENCE DIRECTION.');
  if(!positive(av)) return fail('VALID ATR IS REQUIRED FOR STRUCTURE BUFFERS.');
  if(!q||!q.fresh||!positive(q.bid)||!positive(q.ask)||q.ask<q.bid) return fail('VALID, RECENT BID AND ASK REQUIRED TO CHECK SPREAD AND RISK.');
  const buy=bias==='BUY', direction=buy?1:-1;
  const spread=q.ask-q.bid, halfSpread=spread/2;
  const stopZones=buy?structure.supports:structure.resistances;
  const targetZones=buy?structure.resistances:structure.supports;
  const stop=stopZones[0], target1=targetZones[0], target2=targetZones[1];
  const stopName=buy?'SUPPORT':'RESISTANCE', targetName=buy?'RESISTANCE':'SUPPORT';
  if(!stop) return fail(`NO ACTIVE ${stopName} FOR A STRUCTURE-BASED STOP.`);
  if(!target1||!target2) return fail(`NEED TWO DISTINCT ACTIVE ${targetName} ZONES FOR TP1 AND TP2. NO ARTIFICIAL TARGETS.`);
  const stopBuffer=Math.max(.01,av*STRUCTURE_RULES.stopBufferAtr);
  const targetBuffer=Math.max(.01,av*STRUCTURE_RULES.targetBufferAtr);
  const stopAnchor=buy?stop.low:stop.high;
  const firstAnchor=buy?target1.low:target1.high, secondAnchor=buy?target2.low:target2.high;
  // Mid-price structure -> estimated exit quote, assuming the current spread stays constant.
  // Entry is rounded against the trade; every exit is rounded in the conservative direction.
  const entry=roundCents(buy?q.ask:q.bid,buy);
  const sl=roundCents(stopAnchor-direction*(stopBuffer+halfSpread),!buy);
  const tp1=roundCents(firstAnchor-direction*(targetBuffer+halfSpread),!buy);
  const tp2=roundCents(secondAnchor-direction*(targetBuffer+halfSpread),!buy);
  if(![entry,sl,tp1,tp2].every(x=>Number.isSafeInteger(x)&&x>0)) return fail('INVALID STRUCTURE LEVELS AT DISPLAY PRECISION.');
  const risk=direction*(entry-sl), reward1=direction*(tp1-entry), reward2=direction*(tp2-entry);
  const exitNow=buy?q.bid:q.ask;
  if(risk<=0||direction*(exitNow-sl/100)<=0) return fail('STRUCTURE STOP IS AT OR BEYOND THE CURRENT EXIT QUOTE.');
  if(reward1<=0||reward2<=reward1) return fail(`NEAREST ${targetName} IS TOO CLOSE OR TARGETS OVERLAP AFTER SPREAD AND BUFFER.`);
  if(risk/100<av*STRUCTURE_RULES.minStopAtr) return fail('STRUCTURE STOP IS TOO TIGHT (LESS THAN 0.50 ATR).');
  const ratios=[reward1/risk,reward2/risk];
  // Integer cents let us enforce the exact 1.50 and 2.50 thresholds before display rounding.
  const fails1=2*reward1<2*STRUCTURE_RULES.minRR1*risk, fails2=2*reward2<2*STRUCTURE_RULES.minRR2*risk;
  if(fails1||fails2) {
    return fail(`INSUFFICIENT REWARD: TP1 1:${ratios[0].toFixed(3)} / TP2 1:${ratios[1].toFixed(3)}. ${fails1&&fails2?'BOTH TARGETS':fails1?'TP1':'TP2'} BELOW MINIMUM (UNROUNDED). REQUIRED 1:1.50 / 1:2.50. NO TARGETS SKIPPED OR EXTENDED.`,ratios);
  }
  return {action:bias,levels:{entry:entry/100,sl:sl/100,tp1:tp1/100,tp2:tp2/100},ratios,reason:`STOP BEYOND ${stopName}; TP1 AND TP2 BEFORE THE NEXT TWO ${targetName} ZONES. BOTH REWARD FILTERS PASSED.`,spread};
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
function clearRiskReward() {
  text('rr-state','NO ACTIVE SETUP');
  $('rr-grid').hidden=true; $('rr-note').hidden=true;
  for(const id of ['rr1','rr2']) text(id,'--');
}
function renderRiskReward(levels) {
  clearRiskReward();
  // Calculate against displayed two-decimal reference levels, not a broker fill.
  const rounded=n=>Number(fmt(n).replace(/,/g,''));
  const entry=rounded(levels.entry), risk=Math.abs(entry-rounded(levels.sl));
  if(!positive(risk)) {text('rr-state','NOT AVAILABLE AT DISPLAY PRECISION');return;}
  const rewards=['tp1','tp2'].map(key=>Math.abs(rounded(levels[key])-entry));
  if(!rewards.every(positive)) {text('rr-state','NOT AVAILABLE AT DISPLAY PRECISION');return;}
  rewards.forEach((reward,i)=>text(`rr${i+1}`,`1:${(reward/risk).toFixed(2)}`));
  text('rr-state','MINIMUMS PASSED'); $('rr-grid').hidden=false; $('rr-note').hidden=false;
}
function clearContext(detail='AWAITING CLOSED CANDLES.') {
  for(const key of CONTEXT_KEYS) contextField(key,'--',detail);
  text('coverage','NO ANALYSIS YET.'); text('updated','NOT UPDATED'); clearRiskReward(); clearStructureLevels();
}
function resetView() {
  clearTimeout(expiryTimer); expiryTimer=null;
  setSignal('WAIT'); text('score','--%'); text('score-label','CONFLUENCE SCORE*'); text('price','--'); text('price-state','FETCHING QUOTE...'); clearLevels();
  text('status','FETCHING MARKET DATA AND CALCULATING INDICATORS...'); setContextState('WAITING FOR DATA'); text('explanation','ANALYZING THE MARKET...'); clearContext();
}
function quoteLabel(q) {
  return `${q.fresh?'RECENT MID QUOTE':q.state==='closed'?'MARKET CLOSED / LAST MID QUOTE':'STALE OR UNVERIFIED MID QUOTE'} | BIQUOTE | ${stamp(q.time)}`;
}
function renderQuote(q) { text('price',fmt(q.price)); text('price-state',quoteLabel(q)); }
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
function zoneText(z) {return !z?'NOT FOUND':fmt(z.low)===fmt(z.high)?fmt(z.low):`${fmt(z.low)} - ${fmt(z.high)}`;}
function clearStructureLevels() {
  text('sr-state','AWAITING DATA');
  for(const id of ['s1','s2','r1','r2']) text(id,'--');
}
function renderStructureLevels(structure,tf,historical=false) {
  text('sr-state',`${TF_LABELS[tf]} | ${historical?'HISTORICAL':'ACTIVE ZONES'}`);
  text('s1',zoneText(structure.supports[0])); text('s2',zoneText(structure.supports[1]));
  text('r1',zoneText(structure.resistances[0])); text('r2',zoneText(structure.resistances[1]));
}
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
  text('score',`${a.score}%`); text('score-label',`${a.total} FACTORS AVAILABLE*`);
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
function scheduleExpiry(q,id,hasAnalysis=false,candleDeadline=Infinity) {
  if (!q.fresh) return;
  const deadline=Math.min(q.validUntil,candleDeadline);
  const invalidate=()=>{
    if(id!==requestId) return;
    const quoteExpired=Date.now()>=q.validUntil;
    if(quoteExpired) {q.fresh=false; renderQuote(q);}
    setSignal('WAIT'); clearLevels(); clearRiskReward();
    setContextState(hasAnalysis?'HISTORICAL':'UNAVAILABLE','wait');
    if(hasAnalysis) text('sr-state',`${TF_LABELS[$('timeframe').value]} | HISTORICAL`);
    if(hasAnalysis) {
      text('status',`${quoteExpired?'QUOTE':'CANDLE ANALYSIS'} EXPIRED. PRESS UPDATE FOR A NEW ANALYSIS.`);
      text('explanation','WAIT: THE LAST TECHNICAL ANALYSIS IS HISTORICAL. FRESH QUOTE AND CANDLE DATA ARE REQUIRED FOR AN ACTIVE SETUP.');
    } else {
      // Keep the candle error visible when no valid analysis ever existed.
      text('coverage','QUOTE EXPIRED. PRESS UPDATE TO RETRY BOTH DATA SOURCES.');
    }
    // The quote can outlive the selected timeframe's candles. Expire its label separately.
    if(!quoteExpired) expiryTimer=setTimeout(invalidate,Math.max(0,q.validUntil-Date.now())+50);
  };
  expiryTimer=setTimeout(invalidate,Math.max(0,deadline-Date.now())+50);
}
async function update() {
  const asset=$('asset').value, tf=$('timeframe').value;
  if(!['XAUUSD','BTCUSD'].includes(asset)||!INTERVALS[tf]) return;
  const id=++requestId;
  if(activeRequest) activeRequest.abort();
  const controller=new AbortController(); activeRequest=controller;
  const current=()=>id===requestId&&!controller.signal.aborted;
  $('refresh').disabled=true; resetView();
  try {
    // Independent requests: a failed candle response must not hide a valid price.
    const quotePromise=getJson(`/${asset}?allowStale=true`,controller.signal).then(raw=>{
      const q=parseQuote(raw,asset); if(current()) renderQuote(q); return q;
    });
    const barsPromise=getJson(`/${asset}/ohlc?interval=${tf}&limit=300`,controller.signal).then(raw=>parseBars(raw,asset,tf));
    const [qr,br]=await Promise.allSettled([quotePromise,barsPromise]);
    if(!current()) return;
    const q=qr.status==='fulfilled'?qr.value:null;
    const c=br.status==='fulfilled'?br.value:[];
    const last=c.at(-1);
    if(q&&q.fresh&&Date.now()>=q.validUntil) {q.fresh=false;renderQuote(q);}
    if(!q) {
      text('price',last?fmt(last.close):'--');
      text('price-state',last?`HISTORICAL CANDLE CLOSE ONLY | ${stamp(last.time+INTERVALS[tf])}`:'QUOTE UNAVAILABLE');
    }
    if(c.length<60) {
      const cause=br.status==='rejected'?br.reason.message:`ONLY ${c.length} CLOSED CANDLES; 60 REQUIRED`;
      text('status',`ANALYSIS UNAVAILABLE: ${cause}.`);
      text('explanation',q?'PRICE RECEIVED. NOT ENOUGH VALID CANDLE DATA TO ANALYZE.':`NO VALID ANALYSIS. QUOTE: ${qr.reason.message}.`);
      setContextState('UNAVAILABLE','wait'); clearContext('INSUFFICIENT VALID DATA.');
      text('coverage',`CANDLES: ${cause}. ${q?'QUOTE RECEIVED.':`QUOTE: ${qr.reason.message}.`}`);
      if(q) scheduleExpiry(q,id);
      return;
    }
    const a=analyze(c); renderAnalysis(a,c,tf);
    const candleAge=Date.now()-(last.time+INTERVALS[tf]);
    const candlesFresh=candleAge>=0&&candleAge<=INTERVALS[tf]*2;
    const block=!q?`QUOTE UNAVAILABLE: ${qr.reason.message}`:!q.fresh?(q.state==='closed'?'MARKET CLOSED':'QUOTE STALE OR UNVERIFIED'):!candlesFresh?'LATEST CLOSED CANDLE IS TOO OLD':null;
    // Use the quote midpoint for active zones, or last close for historical context.
    const reference=block?last.close:positive(q.bid)&&positive(q.ask)?(q.bid+q.ask)/2:q.price;
    const structure=findStructureLevels(c,reference,a.av);
    renderStructureLevels(structure,tf,Boolean(block));
    const setup=!block&&a.bias!=='WAIT'?evaluateSetup(a.bias,q,a.av,structure):null;
    const action=setup?.action??'WAIT';
    setSignal(action); setContextState(block?'HISTORICAL':'RECENT DATA',block?'wait':'');
    if(block) {
      text('status',`${block}. HISTORICAL ANALYSIS ONLY.`);
      text('explanation',`WAIT: ${block}. THE CONTEXT BELOW IS HISTORICAL ONLY. NO ACTIVE ENTRY, STOP OR TARGETS.`);
    } else if(setup&&action==='WAIT') {
      text('status','RISK FILTER BLOCKED THE SETUP. NO ACTIVE TRADE LEVELS.');
      text('explanation',`WAIT: ${a.bias} BIAS WITH ${a.score}% CONFLUENCE. ${setup.reason}`);
      text('rr-state','FILTER BLOCKED');
    } else if(action==='WAIT') {
      text('status','NO HIGH-CONFLUENCE SETUP. WAIT FOR CLEARER CONDITIONS.');
      text('explanation',a.score<90?'WAIT: THE AVAILABLE FACTORS DO NOT MEET THE 90% AGREEMENT RULE. NO ACTIVE SETUP.':'WAIT: THE SETUP DOES NOT MEET ALL REQUIRED VOTE AND VOLATILITY CONDITIONS. NO ACTIVE SETUP.');
    } else {
      for(const [key,value] of Object.entries(setup.levels)) text(key,fmt(value));
      renderRiskReward(setup.levels);
      text('status','CONFLUENCE AND RISK FILTERS PASSED. VERIFY YOUR BROKER PRICE BEFORE TRADING.');
      text('explanation',`${action}: ${action==='BUY'?a.bull:a.bear} OF ${a.total} FACTORS AGREE. ${setup.reason} ${TF_LABELS[tf]} STRUCTURE. ENTRY USES THE FEED ${action==='BUY'?'ASK':'BID'}; SPREAD ESTIMATE ${fmt(setup.spread)}.`);
    }
    if(!block) saveHistory(asset,tf,action,a.score,q.price);
    if(q) scheduleExpiry(q,id,true,block?Infinity:last.time+3*INTERVALS[tf]);
  } catch(e) {
    if(current()) {setSignal('WAIT'); clearLevels(); clearContext('ANALYSIS UNAVAILABLE.'); setContextState('UNAVAILABLE','wait'); text('score','--%'); text('score-label','CONFLUENCE SCORE*'); text('status',`ANALYSIS ERROR: ${e.message}`); text('explanation','NO ACTIVE SETUP GENERATED. PRESS UPDATE TO RETRY.');}
  } finally {
    if(current()) { $('refresh').disabled=false; activeRequest=null; }
  }
}
function readHistory() {
  try { const h=JSON.parse(localStorage.getItem(HISTORY_KEY)||'[]'); return Array.isArray(h)?h:[]; } catch {return [];}
}
function saveHistory(asset,tf,action,score,price) {
  const h=readHistory(); h.unshift({asset,tf,action,score,price,version:6,time:new Date().toLocaleString()});
  try {localStorage.setItem(HISTORY_KEY,JSON.stringify(h.slice(0,30)));}catch {/* Storage may be disabled. */}
  renderHistory();
}
function renderHistory() {
  const h=readHistory().filter(x=>x&&['XAUUSD','BTCUSD'].includes(x.asset)&&Object.hasOwn(INTERVALS,x.tf)&&['BUY','SELL','WAIT'].includes(x.action)&&Number.isFinite(x.score)&&positive(x.price));
  const root=$('history'); root.replaceChildren();
  if(!h.length) { const p=document.createElement('p'); p.className='muted'; p.textContent='NO SAVED SIGNALS YET.'; root.append(p); return; }
  for(const x of h.slice(0,12)) {
    const div=document.createElement('div'); div.className='history-item';
    const left=document.createElement('span'),right=document.createElement('span'),small=document.createElement('small'),strong=document.createElement('strong');
    left.append(`${x.asset} / ${x.tf.toUpperCase()}`,document.createElement('br')); small.textContent=`${String(x.time??'')} | ${x.version===6?'V6':'PRE-V6'}`; left.append(small);
    strong.className=x.action.toLowerCase(); strong.textContent=`${x.action} ${x.score}%`;
    right.append(strong,document.createElement('br'),fmt(x.price));div.append(left,right);root.append(div);
  }
}
$('refresh').addEventListener('click',update);
$('asset').addEventListener('change',update);
$('timeframe').addEventListener('change',update);
$('clear-history').addEventListener('click',()=>{try{localStorage.removeItem(HISTORY_KEY);}catch{} renderHistory();});
renderHistory(); update();
if('serviceWorker' in navigator) {
  window.addEventListener('load',()=>navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).then(r=>r.update()).catch(()=>{}));
}
