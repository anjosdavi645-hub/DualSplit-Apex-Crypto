import {distribute} from './volAndRegime.mjs';
import {minute,windows,end} from './config.mjs';

function keepOrExit(positions,all,state,now,equity,broad) {
  const targets = {};
  const urgentSymbols = [];
  for (const p of positions) {
    const s = p.symbol;
    const x = all.find(b=>b.symbol===s);
    const px = +p.mark_price || x?.bid;
    const ret = px/p.avg_cost-1;
    const opened = Date.parse(p.opened_at) || state.lastOpen[s] || now;
    const age = now-opened;
    const value = +p.market_value || +p.qty*p.avg_cost;
    const tiny = value < equity*.01;
    const stop = ret<=-.0065 || (x?.down && x.mom<-.003);
    const take = x && ret>.0045 && (x.z>1.8 || x.slope<0);
    const reverse = x?.down && age>10*minute && !x.dip;
    const timed = tiny && age>=(now>=end-75*minute?3:12)*minute && !broad;
    if (stop) urgentSymbols.push(s);
    else if (!take && !reverse && !timed) targets[s] = value/equity;
  }
  return {targets,urgentSymbols};
}

function selectProbe(good,now) {
  const rank = x=>x.strength+.0005*x.pressure-2*x.spread;
  return good.filter(x=>x.mom>-.0018 && x.pressure>-.75 && x.vol1<.0025 &&
    (x.at===undefined || now-x.at<4500) && (x.volume??1)*x.bid*.042>=5)
    .sort((a,b)=>rank(b)-rank(a))[0];
}

export function decide(all,guard,positions,state,now,fills,total) {
  if (guard.exit) return {targets:{},why:guard.why,urgent:guard.urgent};
  const w = windows[guard.i];
  if (all.filter(x=>x.mom<-.0035).length>=2 || all.filter(x=>x.down).length===3) {
    return {targets:{},why:'breadth breakdown',urgent:true};
  }
  const complete = all.length===3;
  const good = all.filter(x=>x.liquid && !x.down && now>=(state.lastSell[x.symbol]??0)+12*minute);
  const trend = good.filter(x=>x.up);
  const dips = good.filter(x=>x.dip);
  const broad = trend.length>=2;
  const active = broad?trend:dips;
  const gross = broad ? (trend.length===3 ? .85 : .66) : .36;
  const sizing = guard.scale*(guard.leg.floor!==null ? .65 : 1);
  const equity = guard.leg.base*(1+guard.leg.r);
  const {targets,urgentSymbols} = keepOrExit(positions,all,state,now,equity,broad);
  if (urgentSymbols.length) return {targets,urgentSymbols,why:'instrument stop'};
  if (positions.some(p=>!(p.symbol in targets))) return {targets,why:'passive reduction'};
  // A fill target cannot override the remaining profit buffer or wind-down.
  const headroom = guard.leg.floor===null || guard.leg.r>guard.leg.floor+.0015;
  if (!complete || !headroom || fills>=w.max || now>=w.flat-18*minute)
    return {targets,why:!complete?'waiting for feed':'hold'};
  if (active.length) {
    const allocation = distribute(active,all,gross*sizing);
    for (const [symbol,weight] of Object.entries(allocation)) {
      targets[symbol] = Math.max(weight,targets[symbol]??0);
    }
    return {targets,why:broad?'confirmed breadth':'controlled dip',cap:gross*sizing};
  }
  const late = now>=end-75*minute && total<12;
  if (!positions.length && (late || fills<w.target)) {
    const probe = selectProbe(good,now);
    if (probe) {
      targets[probe.symbol] = (late ? .0006 : .0015)*sizing;
      return {targets,why:late?'10:45 activity check':'passive probe',probe:true,cap:.002};
    }
  }
  return {targets,why:'wait for breadth'};
}
