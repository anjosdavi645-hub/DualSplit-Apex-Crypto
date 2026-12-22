import { minute, sum, windows, end } from './config.mjs';
import { api, open, instrument } from './venue.mjs';
import { exitBid } from './marketData.mjs';

export function priceAt(price,step,up) {
  const tick = +step;
  if (!(price>0 && tick>0 && Number.isFinite(price))) throw Error('Invalid book');
  const count = up ? Math.ceil(price/tick-1e-7) : Math.floor(price/tick+1e-7);
  return (count*tick).toFixed(step.split('.')[1]?.length??0);
}
const units = n => Math.floor(n*1e8)/1e8;

export function sizeBuy(m,q,account,needed,room,slice,penalty=1) {
  // The ceiling always needs prints. The displayed quantity can lift our
  // participation from 4.2 to 5.5 percent but cannot replace lost history.
  const estimated = Math.min(.055*q.volume,Math.max(.042*q.volume,.08*q.asks))*penalty;
  const dollars = Math.min(needed,room,slice,+account.cash*.985,+account.equity*.21);
  const qty = units(Math.min(estimated,dollars/q.bid));
  if (!(qty>=+m.min_qty && qty*q.bid>=5 && q.spread<=.00055)) return null;
  return {qty:qty.toFixed(8),limit_price:priceAt(q.bid,m.price_increment,false)};
}

export function choose(plan,positions,account,books,state,now) {
  const equity = +account.equity;
  const values = Object.fromEntries(positions.map(p=>[p.symbol,+p.market_value||+p.qty*p.avg_cost]));
  const exits = positions.filter(p=>!plan.targets[p.symbol]);
  const emergency = p=>plan.urgent || plan.urgentSymbols?.includes(p.symbol);
  exits.sort((a,b)=>Number(!!emergency(b))-Number(!!emergency(a)) || values[b.symbol]-values[a.symbol]);
  for (const p of exits) {
    const urgent = !!emergency(p);
    if (!urgent && now<(state.nextReduce?.[p.symbol]??0)) continue;
    if (now<(state.retries[p.symbol]??0)) continue;
    return {side:'sell',symbol:p.symbol,p,urgent};
  }
  if (exits.length || now<state.nextAdd || !plan.cap) return null;
  const room = plan.cap*equity-sum(Object.values(values));
  const choices = [];
  for (const [symbol,weight] of Object.entries(plan.targets)) {
    const q = books.find(x=>x.symbol===symbol);
    if (!q || now<(state.retries[symbol]??0) || now-q.at>4500) continue;
    const needed = weight*equity-(values[symbol]??0);
    const slice = weight*equity/(plan.probe ? 1 : 3);
    const minimum = plan.probe ? 5 : Math.min(500,slice*.6);
    if (needed>=minimum && room>=5 && q.volume*q.bid*.042>=5) {
      choices.push({side:'buy',symbol,q,needed,slice,room});
    }
  }
  return choices.sort((a,b)=>b.needed-a.needed)[0]??null;
}

export function reduceQty(p,q,m,equity,urgent) {
  // Preserve every decimal of a final close. A true reduction is exempt
  // from the venue's caps, including when the remainder is below min_qty.
  if (urgent || +p.qty*q.bid<=equity*.12) return p.qty;
  const part = units(Math.min(equity*.12/q.bid,Math.max(q.bids,q.volume*.08)));
  if (part<+m.min_qty) return null;
  return +p.qty-part>=+m.min_qty ? part.toFixed(8) : p.qty;
}

export async function prepare(choice,state,account,feed,guard) {
  const {side,symbol,p,urgent} = choice;
  const m = await instrument(symbol,side);
  const q = feed.view().find(x=>x.symbol===symbol);
  const request = {asset_class:'crypto',symbol,side,type:'limit',time_in_force:'gtc'};
  if (side==='buy') {
    if (!q || Date.now()-q.at>4500 || Date.now()>=windows[guard.i].flat-18*minute) return null;
    const penalty = state.penalty[symbol];
    const limits = sizeBuy(m,q,account,choice.needed,choice.room,choice.slice,
      penalty && penalty.until>Date.now() ? penalty.scale : 1);
    return limits ? {...request,...limits} : null;
  }
  if (!q && !urgent) return null;
  const qty = reduceQty(p,q,m,+account.equity,urgent);
  if (!qty) return null;
  let bid = q?.bid;
  if (!bid) {
    try { bid = await exitBid(symbol); }
    catch { bid = +p.mark_price; }
  }
  const price = urgent ? bid*.992 : q.ask;
  return {...request,qty,limit_price:priceAt(price,m.price_increment,!urgent)};
}

// Record the full intent before sending. An uncertain write always reconciles
// against account history before another id can be reserved.
export function reserve(state,request,now) {
  if (state.pending) throw Error('Unresolved order');
  const client_order_id = 'mf1.'+state.commit+'.'+(++state.n);
  state.pending = {request:{...request,client_order_id},at:now};
  state.lastAction = now;
}
export function finishOrder(state,row,now,log) {
  const {symbol,side,status,client_order_id:id,reason} = row;
  if (open(row)) return;
  log('terminal '+id+' '+status+' '+(reason??'')+' '+row.filled_qty+' '+symbol);
  if (status==='rejected') {
    state.retries[symbol] = now + (side==='buy' ? minute : 5000);
    if (side==='buy') {
      const scale = Math.max(.02,(state.penalty[symbol]?.scale??1)*.35);
      state.penalty[symbol] = {scale,until:now+15*minute};
    }
  }
  if (+row.filled_qty>0) {
    if (side==='buy') state.lastOpen[symbol] = now;
    else state.lastSell[symbol] = now;
  }
}

export async function deliver(state,orders,save,log,allowBuy) {
  const {request,at} = state.pending;
  let row = orders.find(o=>o.client_order_id===request.client_order_id);
  if (!row && (Date.now()-at>15_000 || (!allowBuy && request.side==='buy'))) {
    // Stale entry after an outage. Recheck the id directly before retiring it.
    const found = await api('/orders?client_order_id='+encodeURIComponent(request.client_order_id));
    row = found.items[0];
    if (!row) {
      log('expired unaccepted intent '+request.client_order_id);
      state.pending = null;
      save();
      return;
    }
  }
  if (!row) {
    if (Date.now()-at>2000) await instrument(request.symbol,request.side);
    if (request.asset_class!=='crypto' || Date.now()>=end) throw Error('Invalid class or time');
    try {
      row = (await api('/orders','POST',request)).order;
    } catch (e) {
      if ([400,403,409,422].includes(e.status)) {
        state.retries[request.symbol] = Date.now()+(request.side==='sell'?5000:minute);
        log('not accepted '+request.client_order_id+' '+e.code);
        state.pending = null;
        save();
      }
      throw e;
    }
  }
  if (row.client_order_id!==request.client_order_id || row.agent_id!==state.agent)
    throw Error('Receipt mismatch');
  log('venue '+row.client_order_id+' '+row.id+' '+row.status+' '+row.side+' '+row.qty+' '+row.symbol+' @ '+row.limit_price);
  if (request.side==='buy') state.nextAdd = Math.max(state.nextAdd,Date.now()+minute);
  else state.nextReduce[request.symbol] = Date.now()+minute;
  state.pending = null;
  state.watching[row.id] = row.symbol;
  save();
}
