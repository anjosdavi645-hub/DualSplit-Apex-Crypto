import { minute, windows, midnight, end, start, mean } from './config.mjs';

export function newState(commit,agent) {
  return {
    commit,agent,n:0,pending:null,legs:[null,null],
    peak:100000,maxDD:0,nextAdd:0,lastAction:0,
    lastSell:{},lastOpen:{},nextReduce:{},watching:{},
    penalty:{},retries:{},forced:[],signal:'initializing'
  };
}

function updateFloor(i, leg) {
  const rules = windows[i];
  const peak = leg.peakR + 1e-12;
  if (peak < rules.first) return;
  const ladder = [leg.floor ?? 0, rules.floor];
  if (peak >= rules.second) {
    ladder.push(leg.peakR * .75);
    if (i === 0) ladder.push(.0094);
  }
  if (i === 1 && peak >= .025) ladder.push(leg.peakR * .85);
  leg.floor = Math.max(...ladder);
  if (i === 0 && peak >= .02) leg.stopped = 'split target';
  if (leg.r <= leg.floor + .00005) leg.stopped = 'profit floor';
}

function applyBrake(leg, now, equity, flat) {
  const hit = leg.r <= -.0075 + 1e-12 || equity / leg.peak <= .991 + 1e-12;
  if (hit && !leg.liquidate && !leg.stopped) {
    leg.brakes++;
    leg.liquidate = true;
    leg.coolUntil = now + 30 * minute;
    if (leg.brakes > 1) leg.stopped = 'second brake';
  }
  // Cash below a hard threshold stays cash. Do not erase losses by rebasing.
  if (leg.liquidate && flat && now >= leg.coolUntil && !hit) {
    leg.liquidate = false;
  }
}

export function risk(state, now, equity, flat, baseline) {
  if (!Number.isFinite(equity) || equity <= 0) throw Error('Bad equity');
  const i = now >= midnight ? 1 : 0;
  const w = windows[i];
  const ready = now >= w.start && now < end && now >= start;
  state.peak = Math.max(state.peak,equity);
  state.maxDD = Math.max(state.maxDD,1-equity/state.peak);
  if (!ready && !state.legs[i]) {
    return {i, exit:true, urgent:true, why:'outside session', scale:0};
  }
  const leg = state.legs[i] ??= {
    base:baseline || equity,peak:equity,r:0,peakR:0,
    floor:null,stopped:false,brakes:0,coolUntil:0,liquidate:false,seenAt:now
  };
  leg.peak = Math.max(leg.peak,equity,leg.base);
  leg.r = equity/leg.base - 1;
  leg.peakR = leg.peak/leg.base - 1;
  updateFloor(i, leg);
  applyBrake(leg, now, equity, flat);
  if (now >= w.flat || now >= end) leg.stopped = 'cutoff';
  const scale = leg.brakes ? .5 : 1;
  const windDown = now >= w.flat - 10 * minute;
  const urgent = !!leg.stopped || leg.liquidate || !ready || now >= w.flat - 3 * minute;
  const why = leg.stopped || (leg.liquidate ? 'drawdown brake' :
    windDown ? 'cutoff preparation' : !ready ? 'outside session' : 'open');
  return {i,leg,scale,why,exit:urgent || windDown,urgent};
}

export function estimate(legs) {
  const terms = legs.filter(Boolean).map(l => ((1+l.r)/(1+(l.rf??0)))**-9);
  return terms.length ? -365/9 * Math.log(mean(terms)) : 0;
}
