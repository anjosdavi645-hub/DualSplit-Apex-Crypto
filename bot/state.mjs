import {readFileSync,writeFileSync,renameSync,unlinkSync,mkdirSync,appendFileSync,existsSync} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newState } from './riskRatchet.mjs';
export const root=fileURLToPath(new URL('../runtime/',import.meta.url));
export function writeAtomic(file,data) {
  const tmp=file+'.'+process.pid+'.tmp';
  writeFileSync(tmp,JSON.stringify(data)+'\n',{flush:true,mode:0o600});
  renameSync(tmp,file);
}
export function init(commit,agent,live) {
  mkdirSync(root,{recursive:true});
  const file=join(root,live?'state.json':'observe.json');
  const lock=file+'.lock';
  if(existsSync(lock)){
    const pid=Number(readFileSync(lock,'utf8'));
    try { process.kill(pid,0);throw Error('Already running'); }
    catch(e){if(e.code!=='ESRCH')throw e;}
    unlinkSync(lock);
  }
  writeFileSync(lock,String(process.pid),{flag:'wx'});
  process.on('exit',()=>{try{unlinkSync(lock);}catch{}});
  const state=newState(commit,agent);
  if(existsSync(file)) {
    const prior=JSON.parse(readFileSync(file,'utf8'));
    if(prior.agent!==agent || prior.commit!==commit || !Array.isArray(prior.legs) ||
       !Number.isSafeInteger(prior.n)) throw Error('Invalid prior state');
    Object.assign(state,prior);
  }
  if(state.commit!==commit || state.agent!==agent || !Number.isSafeInteger(state.n))throw Error('State mismatch');
  function log(msg){
    const row=new Date().toISOString()+' | '+msg;
    appendFileSync(join(root,live?'telemetry.log':'observe.log'),row+'\n');
    console.log(row);
  }
  return {state,log,save:()=>writeAtomic(file,state)};
}
