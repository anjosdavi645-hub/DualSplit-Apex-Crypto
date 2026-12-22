export const symbols = ['BTC-USD', 'ETH-USD', 'SOL-USD'];
export const start = Date.parse('2026-12-22T12:00:00Z');
export const midnight = Date.parse('2026-12-23T00:00:00Z');
export const end = Date.parse('2026-12-23T12:00:00Z');
export const minute = 60_000;
export const windows = [
  {start, flat: midnight - 15 * minute, first: .007, floor: .004, second: .0125, target: 6, max: 10},
  {start: midnight + 5 * minute, flat: end - 20 * minute, first: .0075, floor: .0045, second: .015, target: 8, max: 14}
];
export const windowPath = '/agents/dualsplit-apex-crypto/window?from=2026-12-22T12:00:00Z&to=2026-12-23T12:00:00Z&class=crypto';
export const clamp = (x, lo, hi) => Math.max(lo, Math.min(x, hi));
export const sum = a => a.reduce((x,y) => x+y,0);
export const mean = a => sum(a) / Math.max(1,a.length);
export const key = s => s.replace('-', '/');
export const pct = x => (100*x).toFixed(4)+'%';
