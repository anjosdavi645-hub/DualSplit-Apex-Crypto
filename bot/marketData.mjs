import { setTimeout as sleep } from 'node:timers/promises';
import { symbols, key, minute, sum, mean } from './config.mjs';

const pair = symbol => symbol.replace('BTC','XBT').replace('-','');
const bucket = t => Math.floor(t / minute);

async function kraken(route, query) {
  const url = new URL(route, 'https://api.kraken.com/0/public/');
  url.search = new URLSearchParams(query).toString();
  const response = await fetch(url, {signal:AbortSignal.timeout(6000),redirect:'error'});
  if (!response.ok) throw Error('Kraken '+response.status);
  const {error,result} = await response.json();
  if (error.length) throw Error('Kraken feed '+error[0]);
  return result;
}

export async function exitBid(symbol) {
  const data = await kraken('Ticker',{pair:pair(symbol)});
  return +Object.values(data)[0].b[0];
}

export class Tape {
  constructor(symbol) {
    this.symbol = symbol;
    this.candles = new Map();
    this.reset();
  }
  reset() {
    this.bbo = null;
    this.prints = [];
    this.pressure = [];
    this.lastTrade = 0;
  }
  async seed() {
    const result = await kraken('OHLC',{pair:pair(this.symbol),interval:1});
    const bars = Object.values(result).find(Array.isArray);
    if (!bars || bars.length < 36) throw Error('Insufficient Kraken history');
    this.candles.clear();
    // The latest, incomplete bar is useful for VWAP but never for order sizing.
    for (const [time,open,,,close,vwap,volume] of bars.slice(-100)) {
      this.candles.set(Math.floor(time/60), {
        open:+open, close:+close, volume:+volume, cost:+vwap*volume
      });
    }
  }
  quote(row, now) {
    const {bid,ask,bid_qty:bids,ask_qty:asks} = row;
    if (!(bid>0 && ask>=bid && bids>0 && asks>0)) {
      this.bbo = null;
      return;
    }
    const mid = (bid+ask)/2;
    this.bbo = {bid,ask,bids,asks,mid,spread:(ask-bid)/mid,at:now};
    this.pressure.push({at:now,v:(bids-asks)/(bids+asks)});
    this.pressure = this.pressure.filter(p=>p.at>now-minute).slice(-1500);
  }
  trade(row,now) {
    const t = Date.parse(row.timestamp);
    if (row.trade_id <= this.lastTrade || !Number.isFinite(t) ||
        Math.abs(t-now)>10_000 || !(row.price>0 && row.qty>0)) return;
    this.lastTrade = row.trade_id;
    this.prints.push({at:t,qty:row.qty});
    const k = bucket(t);
    const bar = this.candles.get(k) ?? {open:row.price,cost:0,volume:0};
    bar.close = row.price;
    bar.cost += row.price*row.qty;
    bar.volume += row.qty;
    this.candles.set(k,bar);
  }
  view(now) {
    const quote = this.bbo;
    if (!quote || now-quote.at>18_000) return null;
    // A print must still be in the venue's trailing minute after transport
    // delay. Stale books do not qualify as an independent liquidity source.
    this.prints = this.prints.filter(p=>now-p.at<50_000);
    const volume = sum(this.prints.filter(p=>now>=p.at).map(p=>p.qty));
    const k = bucket(now);
    const bars = [];
    for (const id of this.candles.keys()) if (id<k-100) this.candles.delete(id);
    for (let i=k-61; i<=k; i++) {
      const bar = this.candles.get(i);
      if (bar) bars.push(bar);
      else if (bars.length) bars.push({close:bars.at(-1).close,volume:0,cost:0});
    }
    const recent = this.pressure.filter(p=>now-p.at<=9000);
    const older = this.pressure.filter(p=>now-p.at>9000 && now-p.at<45000);
    const pressure = mean(recent.map(p=>p.v));
    const improving = older.length>0 && recent.length>0 && pressure>-.25 &&
      pressure>=mean(older.map(p=>p.v))-.03;
    return {...quote,symbol:this.symbol,volume,pressure,improving,bars};
  }
}

export class Feed {
  constructor(log) {
    this.log = log;
    this.books = symbols.map(s=>new Tape(s));
    this.failures = 0;
    this.alive = false;
  }
  start() {
    this.closed = false;
    this.timer = setInterval(()=>{
      if (this.socket && Date.now()-this.pulse>18_000) {
        const old = this.socket;
        this.retry();
        old.close();
      }
    },3000);
    this.connect();
  }
  async connect() {
    try {
      for (const book of this.books) {
        if (this.closed) return;
        book.reset();
        await book.seed();
        await sleep(1100);
      }
      if (this.closed) return;
      this.pulse = Date.now();
      const ws = this.socket = new WebSocket('wss://ws.kraken.com/v2');
      ws.onopen = ()=>{
        for (const channel of ['ticker','trade']) {
          const params = {channel,symbol:symbols.map(key)};
          if (channel==='ticker') params.event_trigger='bbo';
          else params.snapshot=false;
          ws.send(JSON.stringify({method:'subscribe',params}));
        }
      };
      ws.onmessage = event=>{
        if (ws !== this.socket) return;
        this.pulse = Date.now();
        try {
          const msg = JSON.parse(event.data);
          if (msg.error) return ws.close();
          if (msg.channel==='status') {
            this.alive = msg.data[0].system==='online';
            if (!this.alive) return ws.close();
          }
          for (const row of msg.data??[]) {
            const book = this.books.find(b=>key(b.symbol)===row.symbol);
            if (!book) continue;
            if (msg.channel==='ticker') book.quote(row,this.pulse);
            if (msg.channel==='trade') book.trade(row,this.pulse);
          }
          if (this.books.every(b=>b.bbo)) this.failures=0;
        } catch { ws.close(); }
      };
      ws.onerror = ()=>ws.close();
      ws.onclose = ()=>{ if (ws===this.socket) this.retry(); };
    } catch { this.retry(); }
  }
  retry() {
    this.alive = false;
    this.socket = null;
    if (this.closed) return;
    const wait = Math.min(60,2**(++this.failures));
    this.log('Kraken reconnect in '+wait+'s');
    this.retryTimer = setTimeout(()=>this.connect(),wait*1000);
  }
  view(now=Date.now()) {
    if (!this.alive || now-this.pulse>=8000) return [];
    return this.books.map(b=>b.view(now)).filter(Boolean);
  }
  stop() {
    this.closed = true;
    clearInterval(this.timer);
    clearTimeout(this.retryTimer);
    this.socket?.close();
  }
}
