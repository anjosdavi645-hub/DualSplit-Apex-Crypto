import {sum, mean, clamp} from './config.mjs';

function ema(values,span) {
  const k=2/(1+span);
  return values.reduce((acc,x)=>acc+k*(x-acc));
}
export function regime(book) {
  const {bars,mid}=book;
  if(bars.length<35)return null;
  const closes=bars.slice(0,-1).map(b=>b.close).concat(mid);
  const returns=closes.slice(1).map((x,i)=>Math.log(x/closes[i]));
  const change=n=>mid/closes.at(-n-1)-1;
  const rv=n=>Math.sqrt(sum(returns.slice(-n).map(x=>x*x)));
  const fast=ema(closes,5), medium=ema(closes,15);
  const slope=fast/ema(closes.slice(0,-3),5)-1;
  const er=Math.abs(sum(returns.slice(-10)))/Math.max(1e-9,sum(returns.slice(-10).map(Math.abs)));
  const tail=bars.slice(-15),qty=sum(tail.map(b=>b.volume));
  const vwap=qty>0?sum(tail.map(b=>b.cost))/qty:medium;
  const anchor=(medium+vwap)/2;
  const dev=mid/anchor-1;
  const sd=Math.sqrt(mean(closes.slice(-15).map(p=>(p/anchor-1)**2)));
  const z=dev/Math.max(sd,.0001);
  const vol1=rv(1),vol5=rv(5),vol15=rv(15);
  const vol=Math.max(.00035,.65*vol15/Math.sqrt(15)+.35*vol5/Math.sqrt(5));
  const mom=change(5), strength=.55*mom+.45*change(15);
  const up=mid>fast && fast>medium && slope>.00035 && er>=.48 && mom>.00065;
  const down=mid<fast && fast<medium && slope<-.0004 && mom<-.001;
  const dip=dev<=-.0045 && dev>=-.01 && z<=-1.15 && returns.at(-1)>returns.at(-2)
    && returns.at(-1)>-.001 && book.improving;
  return {...book,vol1,vol5,vol15,vol,fast,medium,er,vwap,z,slope,dev,mom,strength,up,down,dip,
    liquid:book.spread<=.00055 && vol1<.005 && vol15<.019};
}
export function distribute(active,all,gross) {
  const benchmark=mean(all.map(x=>x.strength));
  const weights=active.map(x=>(1+clamp((x.strength-benchmark)/x.vol*.10,-.25,.4))/x.vol);
  const denom=sum(weights);
  return Object.fromEntries(active.map((x,i)=>[x.symbol,Math.min(.46,gross*weights[i]/denom)]));
}
