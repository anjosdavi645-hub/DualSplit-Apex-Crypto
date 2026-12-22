import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const original = readFileSync(new URL('./PREDICTED.json', import.meta.url));
const destination = resolve(process.env.MAKEFUN_OUTPUT_DIR || '/output', 'PREDICTED.json');
if (original.byteLength > 16_384 || !original.byteLength) throw Error('Invalid bind length');
const proof = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(original));
if (!proof.handle || !proof.receipt?.signature || proof.order?.id !== proof.receipt.order_id ||
    proof.order?.client_order_id !== proof.receipt.client_order_id ||
    !/^mf1:[a-z2-7]{40}$/.test(proof.receipt.client_order_id)) {
  throw Error('Inconsistent predicted.gg binding');
}
mkdirSync(dirname(destination), {recursive:true});
writeFileSync(destination, original);
