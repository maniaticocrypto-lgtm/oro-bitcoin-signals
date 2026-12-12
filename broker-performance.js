'use strict';
(function(){
 function summarize(rows){const v={n:0,win:0,loss:0,flat:0,gain:0,lossMoney:0,slwin:0};for(const r of rows){v.win+=r[4];v.loss+=r[5];v.flat+=r[6];v.gain+=r[7];v.lossMoney+=r[8];v.slwin+=r[9];}v.n=v.win+v.loss+v.flat;v.net=v.gain-v.lossMoney;v.pf=v.lossMoney>0?v.gain/v.lossMoney:null;return v;}
 const pick=(obj,keys)=>Object.fromEntries(keys.filter(k=>obj&&Object.hasOwn(obj,k)).map(k=>[k,obj[k]]));
 function diagnostic(a,d){
  const s=a.snapshot||{};
  // Explicit allowlist. No access keys, reset token, account/session refs, login, or ticket IDs.
  const snapshot=pick(s,['version','mode','brokerConnected','ready','goldReady','reason','goldReason','currency','balance','equity','floating','today','lot','risk','dailyLimit','maxSetups','riskOK','entryRisk','equityRisk','riskCap','riskAvailable','tfMask','costReserve','deviationPoints','received','brokerStats','accountExposure','quantRealAllowed']);
  if(s.brokerStats)snapshot.brokerStats=pick(s.brokerStats,['ok','asOf','brokerTime','excluded','open','rows','reason']);
  snapshot.positions=(s.positions||[]).map(p=>pick(p,['symbol','side','volume','entry','sl','tp','profit','comment','riskOK','entryRisk','equityRisk']));
  const redact=x=>String(x??'').replace(/[a-f0-9]{64}/gi,'[REDACTED]').replace(/\b\d{7,20}\b/g,'[ID REDACTED]');
  return {format:'onyx-diagnostic-v2',generated:new Date().toISOString(),note:'Private account snapshot, up to 100 latest signals/claims/events. No broker passwords or control tokens. Broker stats count fully closed positions; feed stats are modeled.',control:pick(a,['version','assetPolicy','connected','enabled','active','gold','lastScan','lastCycle','scannerHealthy','engineMode']),snapshot,execution:(a.claims||[]).map(x=>({...pick(x,['asset','action','claimed','status','updated','strategy']),detail:redact(x.detail),signal_id:x.signal_id})),events:(a.events||[]).map(x=>({...pick(x,['occurred','kind']),detail:redact(x.detail)})),signals:pick(d,['release','engineMode','quantPolicy','strategyPolicy','serverTime','monitor','health','stats','statsByAsset','strategyStats','qualityStats','priorQualityStats','stopPolicy','stopRules','history','active','historyHasMore','diagnostics'])};
 }
 window.onyxBrokerStats=Object.freeze({summarize,diagnostic});
})();
