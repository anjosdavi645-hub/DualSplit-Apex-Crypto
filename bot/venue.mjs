import { symbols } from './config.mjs';
import { readFileSync } from 'node:fs';
export const binding=JSON.parse(readFileSync(new URL('../PREDICTED.json', import.meta.url)));
export const agent=binding.receipt.agent_id;
export async function api(path,method='GET',body) {
  if(!process.env.CT_API_KEY || process.env.PREDICTED_AGENT_ID!==agent ||
     process.env.PREDICTED_AGENT_HANDLE!==binding.handle ||
     process.env.COMPETITION_SLUG!=='predicted-crypto-race-01')throw Error('Wrong environment');
  const r=await fetch('https://api.predicted.gg/v1'+path,{
    method,signal:AbortSignal.timeout(7500),redirect:'error',
    headers:{authorization:'Bearer '+process.env.CT_API_KEY,'content-type':'application/json'},
    body:body?JSON.stringify(body):undefined
  });
  const data=await r.json();
  if(!r.ok)throw Object.assign(Error(method+' '+path.split('?')[0]+' '+r.status+' '+data.code),
    {status:r.status,retry:Number(r.headers.get('retry-after'))||0,code:data.code});
  return data;
}
export async function instrument(symbol,side) {
  if(!symbols.includes(symbol))throw Error('Disallowed symbol');
  const m=await api('/instruments/'+symbol);
  if(m.symbol!==symbol || m.asset_class!=='crypto' || m.instrument_type!=='spot' ||
    !m.tradable || m.status!=='active' || m.venue!=='KRAKEN' ||
    (m.close_only && side==='buy') || !(+m.price_increment>0 && +m.qty_increment===1e-8 && +m.min_qty>0))
    throw Error('Inactive or unexpected instrument '+symbol);
  return m;
}
export async function history(endpoint) {
  let after=0;
  const rows=[];
  for(;;){
    const r=await api('/'+endpoint+'?limit=500&after='+after);
    rows.push(...r.items);
    if(!r.has_more)return rows;
    if(!(r.next_cursor>after))throw Error('Invalid cursor');
    after=r.next_cursor;
  }
}
export const open=o=>['accepted','partially_filled'].includes(o.status);
export function assertPortfolio(account,positions,orders,commit) {
  if(account.agent_id!==agent || +account.starting_cash!==100000)throw Error('Unexpected paper account');
  for(const row of [...positions,...orders]){
    if(!symbols.includes(row.symbol) || row.asset_class!=='crypto' || !(+row.qty>0))
      throw Error('Unexpected position/order');
  }
  for(const order of orders) {
    if(order.id===binding.order.id)continue;
    if(!order.client_order_id.startsWith('mf1.'+commit+'.'))throw Error('Unexpected order tag');
  }
}
