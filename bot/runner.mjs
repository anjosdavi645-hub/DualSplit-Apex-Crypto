import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {Feed} from './marketData.mjs';
import {regime} from './volAndRegime.mjs';
import {risk,estimate} from './riskRatchet.mjs';
import {decide} from './dualSplitStrategy.mjs';
import {api,history,assertPortfolio,agent,open,binding} from './venue.mjs';
import {choose,prepare,reserve,deliver,finishOrder} from './trancheExecutor.mjs';
import {root,init} from './state.mjs';
import {end,midnight,start,minute,windowPath,pct} from './config.mjs';

const live = process.argv[2]==='--live';
if (!live && process.argv[2]!=='--observe') throw Error('Choose --observe or --live');
const git = args => execFileSync('git',args,{encoding:'utf8'}).trim();
const commit = process.env.RACE_COMMIT8??'00000000';
if (live && (!/^[a-f0-9]{8}$/.test(commit) ||
    git(['rev-parse','HEAD']).slice(0,8)!==commit ||
    git(['status','--porcelain','--untracked-files=no']))) {
  throw Error('Expected the exact clean submitted commit');
}
const {state,log,save} = init(commit,agent,live);
const feed = new Feed(log);
let errors = 0, report = 0, latestCheck = 0, feedMissing = 0;
let stop = false;
process.on('SIGINT',()=>{stop=true;});
process.on('SIGTERM',()=>{stop=true;});

async function cancel(row) {
  if (!live || row.cancel_requested) return;
  try {
    await api('/orders/'+row.id,'DELETE');
    log('cancel requested '+row.client_order_id);
  } catch(e) {
    if (e.status!==409) throw e;
  }
}

function reconcile(race,now) {
  const maxN = Math.max(0,...race.map(o=>Number(o.client_order_id.split('.')[2])));
  if (!Number.isSafeInteger(maxN)) throw Error('Bad counter');
  if (maxN>state.n) {
    state.n = maxN;
    state.nextAdd = now+minute;
    if (!state.legs.some(Boolean)) state.recovery=true;
  }
  for (const o of race) {
    if (state.watching[o.id] && !open(o)) {
      finishOrder(state,o,now,log);
      delete state.watching[o.id];
    }
  }
}

function enforceExits(plan,guard,positions,equity,halt,now) {
  const inventory = positions.reduce((v,p)=>v+(+p.market_value || +p.qty*p.avg_cost),0);
  if (guard.leg?.floor!=null && inventory>0 &&
      equity-inventory*.0014 <= guard.leg.base*(1+guard.leg.floor)) {
    guard.leg.stopped = 'exit cost buffer';
    plan = {targets:{},why:'exit cost buffer',urgent:true};
  }
  if (halt || (feedMissing && now-feedMissing>90_000 && inventory>0)) {
    plan = {why:halt?'manual or recovery stop':'feed lost',targets:{},urgent:true};
  }
  // Once a stop fires, keep reducing the remainder through quote changes.
  const forced = new Set([...state.forced,...(plan.urgentSymbols??[])]);
  state.forced = positions.map(p=>p.symbol).filter(s=>plan.urgent || forced.has(s));
  if (state.forced.length) {
    for (const s of state.forced) delete plan.targets[s];
    delete plan.cap;
    plan.urgentSymbols = state.forced;
  }
  return plan;
}

async function manageResting(resting,plan,positions,now) {
  for (const row of resting) {
    const buy = row.side==='buy';
    const emergency = plan.urgent || plan.urgentSymbols?.includes(row.symbol);
    const age = now-Date.parse(row.accepted_at);
    const stale = age>(emergency?6500:buy?46_000:52_000);
    const reverse = buy ? (!plan.targets[row.symbol] || !plan.cap) : !!plan.targets[row.symbol];
    const mark = positions.find(p=>p.symbol===row.symbol)?.mark_price;
    const replace = emergency && (buy || +row.limit_price>+mark);
    if (stale || reverse || replace) await cancel(row);
  }
}

async function snapshot(now) {
  latestCheck = now;
  try {
    const snap = await api(windowPath);
    if (snap.agent.id!==agent || snap.gates.pre_window_fills || snap.gates.out_of_class_fills) {
      state.recovery = true;
      log('window mismatch');
    }
    for (const split of snap.splits) {
      const leg = state.legs[split.day==='2026-12-22'?0:1];
      if (leg) leg.rf = +split.rf;
    }
    log('snapshot '+JSON.stringify(snap.gates)+' MPPM='+snap.summary.mppm_gamma10);
    save();
  } catch(e) {
    if (e.status===429) throw e;
    log('snapshot unavailable '+e.message);
  }
}

async function step() {
  // Poll open and closed orders before positions. A still-pending cancel
  // blocks replacement until the venue confirms a terminal order status.
  const orders = await history('orders');
  const [account,positions,fills] = await Promise.all([
    api('/account'),api('/positions').then(x=>x.items),history('fills')
  ]);
  assertPortfolio(account,positions,orders,commit);
  const now = Date.now();
  const offset = Date.parse(account.as_of)-now;
  if (!Number.isFinite(offset) || Math.abs(offset)>30_000) throw Error('Check UTC clock');
  const equity = +account.equity;
  const race = orders.filter(o=>o.id!==binding.order.id);
  const resting = race.filter(open);
  const counted = fills.filter(f=>Date.parse(f.filled_at)>=start && Date.parse(f.filled_at)<end);
  if (counted.some(f=>f.asset_class!=='crypto')) throw Error('Non-crypto fill');
  reconcile(race,now);
  const i = now>=midnight?1:0;
  const splitFills = counted.filter(f=>(Date.parse(f.filled_at)>=midnight?1:0)===i).length;
  const flat = !positions.length && !resting.length;
  const guard = risk(state,now,equity,flat,i===0?+account.starting_cash:undefined);
  const books = feed.view(now).map(regime).filter(Boolean);
  if (books.length===3) feedMissing=0;
  else if (!feedMissing) feedMissing=now;
  const halt = stop || existsSync(join(root,'FLATTEN')) || state.recovery;
  const signal = decide(books,guard,positions,state,now,splitFills,counted.length);
  const plan = enforceExits(signal,guard,positions,equity,halt,now);
  state.signal = plan.why;
  state.lastEquity = equity;
  state.lastPoll = now;
  state.fills = counted.length;
  state.inventory = positions.map(p=>[p.symbol,p.qty]);
  state.resting = resting.map(o=>o.client_order_id);
  if (now-report>=minute || !report) {
    report = now;
    const r = state.legs.map(l=>l?pct(l.r):'--');
    log(['Split '+(i+1),equity.toFixed(2),...r,pct(state.maxDD),estimate(state.legs).toFixed(5),
      counted.length,state.inventory.map(([s,q])=>q+' '+s).join(', ')||'cash',plan.why,
      'open='+resting.length,'books='+books.length].join(' | '));
    if (now>=end-75*minute && counted.length<12) log('activity check: '+counted.length+'/12');
  }
  save();
  if (!live) {
    log('Observe only: '+JSON.stringify(books.map(b=>({s:b.symbol,bid:b.bid,ask:b.ask,
      vol50:b.volume,er:b.er,z:b.z,mom:b.mom,up:b.up,dip:b.dip}))));
    return books.length===3 || stop;
  }
  if (state.pending) {
    await deliver(state,orders,save,log,!!plan.cap && !!plan.targets[state.pending.request.symbol]);
    return false;
  }
  if (resting.length) {
    await manageResting(resting,plan,positions,now);
    return false;
  }
  if (flat && (halt || guard.exit)) {
    const bind = orders.find(o=>o.id===binding.order.id);
    if (bind && open(bind)) {
      await cancel(bind);
      return false;
    }
    if (halt || now>=end) return true;
  }
  if (now>=end) return true;
  if (now<start) return false;
  const choice = choose(plan,positions,account,books,state,now);
  if (choice) {
    const req = await prepare(choice,state,account,feed,guard);
    if (req) {
      reserve(state,req,Date.now());
      save();
      await deliver(state,orders,save,log,!!plan.cap);
      return false;
    }
  }
  if (now-latestCheck>=5*minute) await snapshot(now);
  return false;
}

log((live?'live ':'observe ')+commit+' '+binding.handle);
feed.start();
try {
  while (true) {
    try {
      if (await step()) break;
      errors=0;
      await sleep(live?3500:4500);
    } catch(e) {
      log('retry '+e.message);
      const backoff = Math.min(60,2**Math.min(++errors,6));
      await sleep(1000*Math.max(backoff,e.retry||0)+Math.random()*650);
    }
  }
} finally {
  feed.stop();
  save();
  log('runner stopped');
}
