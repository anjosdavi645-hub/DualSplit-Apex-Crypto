import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start, midnight, end, minute, symbols } from '../bot/config.mjs';
import { risk,newState,estimate } from '../bot/riskRatchet.mjs';
import { decide } from '../bot/dualSplitStrategy.mjs';
import { regime,distribute } from '../bot/volAndRegime.mjs';
import { Tape } from '../bot/marketData.mjs';
import { writeAtomic } from '../bot/state.mjs';
import { sizeBuy,priceAt,reserve,choose,deliver,finishOrder,reduceQty } from '../bot/trancheExecutor.mjs';
import { agent,assertPortfolio,binding } from '../bot/venue.mjs';

const fresh=()=>newState('abcdef12',agent);
const account={equity:'100000',cash:'100000',starting_cash:'100000',agent_id:agent};
const m={price_increment:'0.1',min_qty:'0.00006'};
const book={symbol:symbols[0],bid:45000,ask:45000.1,spread:.000003,volume:1,asks:.1};
const pos={symbol:book.symbol,asset_class:'crypto',qty:'0.20000001',market_value:'9000',avg_cost:'45000',mark_price:'45000'};
const first=start+60*minute;
const second=midnight+5*minute;
test('two split baselines, no trades in the midnight gap',()=>{
  const s=fresh();
  risk(s,first,100000,true);
  assert.equal(risk(s,midnight-15*minute,100630,false).urgent,true);
  assert.equal(risk(s,midnight+4*minute,100610,true).exit,true);
  assert.equal(s.legs[1],null);
  assert.equal(risk(s,second,100610,true).leg.r,0);
  assert.equal(s.legs[0].base,100000);
  assert.equal(risk(s,end-20*minute,100700,false).urgent,true);
});
test('ratchets rise monotonically and stay closed after a trigger',()=>{
  const s=fresh();
  risk(s,first,100000,true);
  assert.equal(risk(s,first+1,100700,false).leg.floor,.004);
  assert.equal(risk(s,first+2,101250,false).leg.floor,.0094);
  assert.equal(risk(s,first+3,100935,false).urgent,true);
  assert.equal(risk(s,first+4,101600,true).exit,true);
  const t=fresh();
  risk(t,first,100000,true);
  assert.equal(risk(t,first+1,102000,false).why,'split target');
  risk(t,second,101000,true);
  assert.equal(risk(t,second+1,101800,false).leg.floor,.0045);
  assert.ok(Math.abs(risk(t,second+2,103020,false).leg.floor-.015)<1e-10);
  assert.ok(Math.abs(risk(t,second+3,104030,false).leg.floor-.0255)<1e-10);
});
test('start loss and peak drawdown, cooldown cannot reopen below the hard threshold',()=>{
  const s=fresh();
  risk(s,first,100000,true);
  assert.ok(risk(s,first+1,99250,false).urgent);
  assert.ok(risk(s,first+31*minute,99240,true).exit);
  const t=fresh();
  risk(t,first,100000,true);
  risk(t,first+1,100600,false);
  assert.ok(risk(t,first+2,99600,false).urgent);
  assert.equal(risk(t,first+31*minute,100000,true).scale,.5);
});
test('MPPM ranks balanced gains above equal total arithmetic return with a loss',()=>{
  assert.ok(estimate([{r:.005},{r:.005}])>estimate([{r:.02},{r:-.01}]));
  assert.ok(estimate([{r:0,rf:.00005}])<0);
});
test('Kraken volume excludes expired prints, duplicates and historical data',()=>{
  const t=new Tape(book.symbol);
  t.quote({bid:10,ask:11,bid_qty:1,ask_qty:2},first);
  const p={price:10,qty:2,timestamp:new Date(first).toISOString(),trade_id:20};
  t.trade(p,first); t.trade(p,first);
  assert.equal(t.view(first).volume,2);
  t.quote({bid:10,ask:11,bid_qty:1,ask_qty:2},first+51000);
  assert.equal(t.view(first+51000).volume,0);
  assert.equal(t.view(first+81000),null);
});
test('price ticks, quantity granularity, equity and conservative volume budgets',()=>{
  assert.equal(priceAt(99.91,'0.1',false),'99.9');
  assert.equal(priceAt(99.91,'0.1',true),'100.0');
  for(const volume of [.0001,.03,.9,2,32,10000]){
    const order=sizeBuy(m,{...book,volume},account,50000,50000,50000);
    if(!order){assert.ok(volume<.003);continue;}
    assert.ok(+order.qty<=volume*.055);
    assert.ok(order.qty*order.limit_price<=21000);
    assert.match(order.qty,/^\d+\.\d{8}$/);
  }
  assert.equal(sizeBuy(m,{...book,volume:0},account,300,300,300),null);
});
test('restart preserves an in-flight id and resolves it without a second POST',async()=>{
  const path=mkdtempSync(join(tmpdir(),'ds-')),file=join(path,'state.json');
  try{
    const s=fresh();
    const req={side:'buy',symbol:book.symbol,qty:'0.01',limit_price:'45000'};
    reserve(s,req,first);
    writeAtomic(file,s);
    const restored=JSON.parse(readFileSync(file,'utf8'));
    assert.throws(()=>reserve(restored,req,first+1));
    const row={...restored.pending.request,id:'id1',agent_id:agent,status:'filled',filled_qty:req.qty};
    await deliver(restored,[row],()=>writeAtomic(file,restored),()=>{},false);
    assert.equal(restored.pending,null);
    assert.equal(row.client_order_id,'mf1.abcdef12.1');
    reserve(restored,req,first+2);
    assert.equal(restored.pending.request.client_order_id,'mf1.abcdef12.2');
  }finally{unlinkSync(file);rmdirSync(path);}
});
test('hard exits use remaining position, bypass ordinary pacing, never cross flat',()=>{
  const s=fresh();s.nextReduce={[pos.symbol]:first+minute};
  assert.equal(choose({targets:{}},[pos],account,[],s,first),null);
  const exit=choose({targets:{},urgent:true},[pos],account,[],s,first);
  assert.equal(exit.p.qty,'0.20000001');
  assert.equal(exit.side,'sell');
  assert.doesNotThrow(()=>assertPortfolio(account,[pos],[binding.order],s.commit));
  assert.throws(()=>assertPortfolio(account,[{...pos,symbol:'PAXG-USD'}],[],s.commit));
  assert.throws(()=>assertPortfolio(account,[{...pos,asset_class:'stock'}],[],s.commit));
  finishOrder(s,{...pos,side:'buy',status:'rejected',reason:'volume_cap',filled_qty:'0'},first,()=>{});
  assert.ok(s.penalty[pos.symbol].scale<1);
});
test('reducing a partial fill preserves precision even under minimum size',()=>{
  const q={...book,bids:.3};
  const large={...pos,qty:'1.23456789'};
  const remainder={...pos,qty:'0.00000002'};
  assert.equal(reduceQty(large,q,m,100000,false),'0.26666666');
  assert.equal(reduceQty(remainder,q,m,100000,false),remainder.qty);
  assert.equal(reduceQty(large,null,m,100000,true),large.qty);
});
test('a position with a breached stop must exit even during a rebound in the basket',()=>{
  const s=fresh();
  const g=risk(s,first,100000,true);
  const losing={...pos,mark_price:'44500'};
  const plan=decide([],g,[losing],s,first,1,1);
  assert.deepEqual(plan.urgentSymbols,[pos.symbol]);
  assert.equal(choose(plan,[losing],account,[],s,first).urgent,true);
});
test('broad trend, inverse risk weights, selloff and activity check',()=>{
  const s=fresh(),guard=risk(s,first,100000,true);
  const books=symbols.map((symbol,i)=>regime({...book,symbol,mid:103.2,pressure:.2,
    bars:Array.from({length:63},(_,n)=>({close:100+n*.05,cost:100+n*.05,volume:1}))}));
  assert.ok(books.every(x=>x.up && x.er>.99 && x.vol15>x.vol1));
  const plan=decide(books,guard,[],s,first,0,0);
  assert.equal(plan.why,'confirmed breadth');
  assert.ok(Math.abs(Object.values(plan.targets).reduce((a,b)=>a+b,0)-.85)<1e-9);
  books[0].vol*=2;
  const weights=distribute(books,books,.6);
  assert.ok(weights[symbols[0]]<weights[symbols[1]]);
  assert.ok(decide(books.map(b=>({...b,mom:-.01})),guard,[pos],s,first,0,0).urgent);
  const late=end-75*minute;
  const g=risk(s,late,100000,true);
  const quiet=books.map(b=>({...b,up:false,dip:false,mom:0}));
  assert.equal(decide(quiet,g,[],s,late,8,9).why,'10:45 activity check');
  assert.equal(decide(quiet,g,[],s,late,8,12).probe,undefined);
});
