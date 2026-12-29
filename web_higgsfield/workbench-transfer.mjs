import {readFileSync} from 'node:fs';
import {open, mkdir, rename, unlink} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

export function config(dir) {
  try {
    const c=JSON.parse(readFileSync(path.join(dir,'r2-video.json'),'utf8'));
    if(!/^https:\/\/[a-z0-9.-]+$/.test(c.origin)||!/^[a-zA-Z0-9_-]{43,128}$/.test(c.importKey))throw Error();
    return c;
  }catch(e){if(e.code!=='ENOENT')console.warn('视频云存储配置无效，保留本地交付');return null}
}

// A stalled transfer must not block submissions or cause a second generation.
export function createDelivery(cfg,{request=fetch,sleep=delay,save,local,log=()=>{}}) {
  const pending=new WeakMap(), waiting=[];
  let active=0;
  async function slot(run) {
    if(active>=3) await new Promise(resolve=>waiting.push(resolve));
    else active++;
    try{return await run()}finally{if(waiting.length)waiting.shift()();else active--}
  }
  async function transfer(t) {
    const output=t.output, stopped=()=>t.deleted||t.output!==output;
    let failures=0, bytes=0;
    while(!stopped() && failures<4){
      try {
        const r=await request(`${cfg.origin}${cfg.relay?'/api/frame-r2':''}/import/${t.id}`,{
          method:'POST',redirect:'error',signal:AbortSignal.timeout(85000),
          headers:{Authorization:'Bearer '+cfg.importKey,'Content-Type':'application/json'},
          body:JSON.stringify({source:output})
        });
        if(!r.ok){
          await r.body?.cancel();
          if([400,401,403,410].includes(r.status))break;
          throw Error();
        }
        const d=await r.json();
        if(stopped())return;
        if(d.ready===true && d.size>=64 && d.expires>Date.now()) {
          t.cloudReadyUntil=d.expires;t.status='已完成';await save();
          log(`视频云端已校验 ${t.id.slice(0,8)}`);return;
        }
        if(r.status!==202||!Number.isSafeInteger(d.bytes)||d.bytes<=bytes||d.bytes>=d.size)throw Error();
        bytes=d.bytes;failures=0;
      }catch{
        failures++;
        if(failures<4)await sleep(1500*2**failures);
      }
    }
    if(!stopped()){
      log(`云端传输未完成，改用本地分段下载 ${t.id.slice(0,8)}`);
      await local(t);
      if(!stopped()){t.status='已完成';await save()}
    }
  }
  function start(t){
    if(pending.has(t))return pending.get(t);
    const p=slot(async()=>{
      try {await transfer(t)}
      catch {
        if(t.deleted)return;
        t.transferFailures=(t.transferFailures||0)+1;
        t.transferRetryAt=Date.now()+30000;
        t.status=t.transferFailures>=4?'视频转存失败':'视频转存待重试';
        log(`视频传输等待重试 ${t.id.slice(0,8)} (${t.transferFailures})`);
        await save();
      }
    }).finally(()=>pending.delete(t));
    pending.set(t,p);
    return p;
  }
  return {
    enabled:!!cfg,
    applies:t=>!!(cfg && t.cloudTransfer && t.output),
    status(t) {
      if(t.cloudReadyUntil>Date.now())return {ready:true,storage:'frame-r2-v1',expires:t.cloudReadyUntil};
      if(pending.has(t))return {ready:false};
      if(t.cloudReadyUntil || t.transferFailures>=4)return {ready:false,failed:true};
      if(!(t.transferRetryAt>Date.now())){
        t.status='视频转存中';
        void start(t).catch(()=>log('视频传输状态保存失败'));
      }
      return {ready:false};
    }
  };
}

// When the source blocks Workers, retry only the broken range, not the whole MP4.
export async function rangedFile(t,dir,{request=fetch,sleep=delay}={}) {
  const source=t.output, u=new URL(source);
  if(u.protocol!=='https:'||u.port||u.username||u.password||!/^[a-z0-9-]+\.cloudfront\.net$/.test(u.hostname))
    return null;
  await mkdir(dir,{recursive:true});
  const target=path.join(dir,`higgsfield_${t.id}.mp4`),tmp=target+'.'+randomUUID()+'.part';
  const handle=await open(tmp,'wx');
  let pos=0,total,etag;
  try{
    while(!total || pos<total){
      let chunk;
      for(let n=0;n<4;n++){
        if(t.deleted||source!==t.output)throw Error('任务已变更');
        const end=Math.min(total||Infinity,pos+2097152)-1;
        let r;
        try{
          r=await request(source,{headers:{Range:`bytes=${pos}-${end}`,'Accept-Encoding':'identity',...(etag?{'If-Match':etag}:{})},
            signal:AbortSignal.timeout(60000),redirect:'error'});
          if(!pos&&r.status===200)return null;
          const m=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(r.headers.get('content-range')||'');
          if(r.status!==206||!m||+m[1]!==pos||+m[2]!==Math.min(end,+m[3]-1)||+m[3]<64||+m[3]>2147483648||
             (total&&total!==+m[3])||(etag&&r.headers.get('etag')!==etag))throw Error();
          const len=+m[2]-pos+1;
          if(Number(r.headers.get('content-length'))!==len)throw Error();
          const b=Buffer.from(await r.arrayBuffer());
          if(b.length!==len||(!pos&&b.toString('ascii',4,8)!=='ftyp'))throw Error();
          total=+m[3];etag=r.headers.get('etag');
          if(!etag&&total>len)return null;
          chunk=b;break;
        }catch{if(n===3)throw Error('视频分段读取失败');await sleep(1000*2**n)}
        finally{if(r&&!r.bodyUsed)await r.body?.cancel().catch(()=>{})}
      }
      await handle.writeFile(chunk);pos+=chunk.length;
    }
    if(t.deleted||source!==t.output||(await handle.stat()).size!==total)throw Error('视频传输未完成');
    await handle.close();await rename(tmp,target);return target;
  } finally {await handle.close().catch(()=>{});await unlink(tmp).catch(()=>{})}
}
