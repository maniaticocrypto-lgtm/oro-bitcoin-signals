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
function reasons(items) { const root=$('reasons'); root.replaceChildren(); for(const value of items) { const li=document.createElement('li'); li.textContent=value; root.append(li); } }
function resetView() {
  clearTimeout(expiryTimer); expiryTimer=null;
  setSignal('WAIT'); text('score','--%'); text('score-label','CONFLUENCE SCORE*'); text('price','--'); text('price-state','FETCHING QUOTE...'); clearLevels();
  text('status','FETCHING MARKET DATA AND CALCULATING INDICATORS...'); text('trend-tag','WAITING FOR DATA'); text('explanation','ANALYZING THE MARKET...'); reasons(['FETCHING CLOSED CANDLES.']);
  for(const id of ['ema','rsi','macd','atr','candle']) text(id,'--'); text('updated','NOT UPDATED');
}
function quoteLabel(q) {
  return `${q.fresh?'RECENT MID QUOTE':q.state==='closed'?'MARKET CLOSED / LAST MID QUOTE':'STALE OR UNVERIFIED MID QUOTE'} | BIQUOTE | ${stamp(q.time)}`;
}
function renderQuote(q) { text('price',fmt(q.price)); text('price-state',quoteLabel(q)); }
function renderIndicators(a,c) {
  text('score',`${a.score}%`); text('score-label',`${a.total} FACTORS AVAILABLE*`);
  text('trend-tag',a.e20>a.e50?'BULLISH EMA TREND':a.e20<a.e50?'BEARISH EMA TREND':'NEUTRAL EMA TREND');
  text('ema',`20: ${fmt(a.e20)} / 50: ${fmt(a.e50)} / 200: ${a.e200===null?'N/A':fmt(a.e200)}`);
  text('rsi',a.rv.toFixed(1)); text('macd',`${a.macd>a.signal?'BULLISH':a.macd<a.signal?'BEARISH':'NEUTRAL'} / ${fmt(a.macd)}`);
  text('atr',fmt(a.av)); text('candle',a.candle);
  text('updated',`${c.length} CLOSED BARS | LAST OPEN ${stamp(c.at(-1).time)}`);
  reasons([...a.why,`AGREEMENT: ${a.bull} BULLISH / ${a.bear} BEARISH / ${a.neutral} NEUTRAL. ${a.total}/6 FACTORS AVAILABLE.`]);
}
function scheduleExpiry(q,id) {
  if (!q.fresh) return;
  const invalidate=()=>{
    if(id!==requestId) return;
    q.fresh=false;
    renderQuote(q); setSignal('WAIT'); clearLevels();
    text('status','QUOTE EXPIRED. PRESS UPDATE FOR A NEW ANALYSIS.');
    text('explanation','LAST TECHNICAL ANALYSIS IS HISTORICAL. NO ACTIVE SETUP WITHOUT A FRESH QUOTE.');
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
      reasons([`CANDLES: ${cause}.`,q?'QUOTE RECEIVED.':`QUOTE: ${qr.reason.message}.`]);
      if(q) scheduleExpiry(q,id);
      return;
    }
    const a=analyze(c); renderIndicators(a,c);
    const candleAge=Date.now()-(last.time+INTERVALS[tf]);
    const candlesFresh=candleAge>=0&&candleAge<=INTERVALS[tf]*2;
    const block=!q?`QUOTE UNAVAILABLE: ${qr.reason.message}`:!q.fresh?(q.state==='closed'?'MARKET CLOSED':'QUOTE STALE OR UNVERIFIED'):!candlesFresh?'LATEST CLOSED CANDLE IS TOO OLD':null;
    const action=block?'WAIT':a.action;
    setSignal(action);
    if(block) {
      text('status',`${block}. HISTORICAL ANALYSIS ONLY.`);
      text('explanation','INDICATORS ARE SHOWN FOR REFERENCE. ENTRY, STOP LOSS AND TARGETS ARE BLOCKED UNTIL BOTH DATA SOURCES ARE FRESH.');
    } else if(action==='WAIT') {
      text('status','NO HIGH-CONFLUENCE SETUP. WAIT FOR CLEARER CONDITIONS.');
      text('explanation',`INDICATORS DO NOT MEET THE 90% AGREEMENT RULE. ${a.bull} BULLISH, ${a.bear} BEARISH, ${a.neutral} NEUTRAL. NO ACTIVE LEVELS.`);
    } else {
      for(const [key,value] of Object.entries(a.levels)) text(key,fmt(value));
      text('status','SIGNAL CONDITIONS MET. REVIEW THE LEVELS BEFORE TRADING.');
      text('explanation',`${action} TECHNICAL SETUP BASED ON ${a.total} AVAILABLE FACTORS AND CLOSED CANDLES. ENTRY IS THE LAST CLOSED CANDLE PRICE, NOT A LIVE EXECUTION PRICE. NOT A GUARANTEE.`);
    }
    if(!block) saveHistory(asset,tf,action,a.score,q.price);
    if(q) scheduleExpiry(q,id);
  } catch(e) {
    if(current()) {setSignal('WAIT'); clearLevels(); text('status',`ANALYSIS ERROR: ${e.message}`); text('explanation','NO ACTIVE SETUP GENERATED. PRESS UPDATE TO RETRY.');}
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
