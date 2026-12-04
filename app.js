'use strict';
const $ = id => document.getElementById(id);
const API = 'https://biquote.io/api';
const INTERVALS = {'1m':60000,'5m':300000,'15m':900000,'30m':1800000,'1h':3600000,'4h':14400000,'1d':86400000};
const MAX_QUOTE_AGE = 300000;
const HISTORY_KEY = 'obs-history';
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
  return {price,time,age,state,fresh,validUntil:fresh ? now+MAX_QUOTE_AGE-age : now};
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
  const action=strong?(bull>bear?'BUY':'SELL'):'WAIT';
  const direction=action==='BUY'?1:action==='SELL'?-1:0;
  const entry=last.close,dist=Math.max(av,entry*.0005);
  const levels=direction ? {entry,sl:entry-direction*dist*1.5,tp1:entry+direction*dist,tp2:entry+direction*dist*2,tp3:entry+direction*dist*3} : null;
  return {levels,score,action,bull,bear,neutral,total,rv,av,e20,e50,e200,macd,signal,candle,why,strong};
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
function clearLevels() { for(const id of ['entry','sl','tp1','tp2','tp3']) text(id,'--'); }
// V4 context is descriptive only. It does not add votes or alter analyze().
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
  for(const id of ['rr1','rr2','rr3']) text(id,'--');
}
function renderRiskReward(levels) {
  clearRiskReward();
  // Calculate against displayed two-decimal reference levels, not a broker fill.
  const rounded=n=>Number(fmt(n).replace(/,/g,''));
  const entry=rounded(levels.entry), risk=Math.abs(entry-rounded(levels.sl));
  if(!positive(risk)) {text('rr-state','NOT AVAILABLE AT DISPLAY PRECISION');return;}
  const rewards=['tp1','tp2','tp3'].map(key=>Math.abs(rounded(levels[key])-entry));
  if(!rewards.every(positive)) {text('rr-state','NOT AVAILABLE AT DISPLAY PRECISION');return;}
  rewards.forEach((reward,i)=>text(`rr${i+1}`,`1:${(reward/risk).toFixed(2)}`));
  text('rr-state','REFERENCE RATIOS'); $('rr-grid').hidden=false; $('rr-note').hidden=false;
}
function clearContext(detail='AWAITING CLOSED CANDLES.') {
  for(const key of CONTEXT_KEYS) contextField(key,'--',detail);
  text('coverage','NO ANALYSIS YET.'); text('updated','NOT UPDATED'); clearRiskReward();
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
  const recent=c.slice(-60), highs=[], lows=[];
  for(let i=2;i<recent.length-2;i++) {
    const x=recent[i], left=recent.slice(i-2,i), right=recent.slice(i+1,i+3);
    if(left.every(b=>x.high>=b.high)&&right.every(b=>x.high>b.high)) highs.push(x.high);
    if(left.every(b=>x.low<=b.low)&&right.every(b=>x.low<b.low)) lows.push(x.low);
  }
  if(highs.length<2||lows.length<2) return {value:'UNCONFIRMED',detail:'NEED TWO CONFIRMED SWING HIGHS AND LOWS.',tone:'wait'};
  const h=Math.sign(highs.at(-1)-highs.at(-2)), l=Math.sign(lows.at(-1)-lows.at(-2));
  const detail=`${h>0?'HIGHER HIGH':h<0?'LOWER HIGH':'EQUAL HIGH'} / ${l>0?'HIGHER LOW':l<0?'LOWER LOW':'EQUAL LOW'}.`;
  return h>0&&l>0?{value:'BULLISH',detail,tone:'buy'}:h<0&&l<0?{value:'BEARISH',detail,tone:'sell'}:{value:'RANGING / MIXED',detail,tone:'wait'};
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
function scheduleExpiry(q,id,hasAnalysis=false) {
  if (!q.fresh) return;
  const invalidate=()=>{
    if(id!==requestId) return;
    q.fresh=false;
    renderQuote(q); setSignal('WAIT'); clearLevels(); clearRiskReward();
    setContextState(hasAnalysis?'HISTORICAL':'UNAVAILABLE','wait');
    if(hasAnalysis) {
      text('status','QUOTE EXPIRED. PRESS UPDATE FOR A NEW ANALYSIS.');
      text('explanation','WAIT: THE LAST TECHNICAL ANALYSIS IS HISTORICAL. A FRESH QUOTE IS REQUIRED FOR AN ACTIVE SETUP.');
    } else {
      // Keep the candle error visible when no valid analysis ever existed.
      text('coverage','QUOTE EXPIRED. PRESS UPDATE TO RETRY BOTH DATA SOURCES.');
    }
  };
  expiryTimer=setTimeout(invalidate,Math.max(0,q.validUntil-Date.now())+50);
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
    const action=block?'WAIT':a.action;
    setSignal(action); setContextState(block?'HISTORICAL':'RECENT DATA',block?'wait':'');
    if(block) {
      text('status',`${block}. HISTORICAL ANALYSIS ONLY.`);
      text('explanation',`WAIT: ${block}. THE CONTEXT BELOW IS HISTORICAL ONLY. NO ACTIVE ENTRY, STOP OR TARGETS.`);
    } else if(action==='WAIT') {
      text('status','NO HIGH-CONFLUENCE SETUP. WAIT FOR CLEARER CONDITIONS.');
      text('explanation',a.score<90?'WAIT: THE AVAILABLE FACTORS DO NOT MEET THE 90% AGREEMENT RULE. NO ACTIVE SETUP.':'WAIT: THE SETUP DOES NOT MEET ALL REQUIRED VOTE AND VOLATILITY CONDITIONS. NO ACTIVE SETUP.');
    } else {
      for(const [key,value] of Object.entries(a.levels)) text(key,fmt(value));
      renderRiskReward(a.levels);
      text('status','SIGNAL CONDITIONS MET. REVIEW THE LEVELS BEFORE TRADING.');
      text('explanation',`${action}: ${action==='BUY'?a.bull:a.bear} OF ${a.total} AVAILABLE FACTORS SUPPORT THIS DIRECTION. THE ENTRY IS THE LAST CLOSED CANDLE PRICE, NOT A LIVE EXECUTION PRICE.`);
    }
    if(!block) saveHistory(asset,tf,action,a.score,q.price);
    if(q) scheduleExpiry(q,id,true);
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
  const h=readHistory(); h.unshift({asset,tf,action,score,price,time:new Date().toLocaleString()});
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
    left.append(`${x.asset} / ${x.tf.toUpperCase()}`,document.createElement('br')); small.textContent=String(x.time??''); left.append(small);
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
