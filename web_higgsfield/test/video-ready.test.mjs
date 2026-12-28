import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {createGateway} from '../../OpenAI-API/gateway.mjs';
test('slow local transfer gates both protocols, shares one download, preserves Range, rejects HTML',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'hf-mp4-')),id=randomUUID(),bad=randomUUID(),key=randomUUID();
 const bytes=Buffer.from('0000ftypisom'+'.'.repeat(180));let gets=0,release;const hold=new Promise(r=>release=r);
 const listen=async s=>{s.listen(0,'127.0.0.1');await once(s,'listening');return s.address().port};
 const source=createServer(async(req,res)=>{if(req.url==='/bad')return res.end('<html>not video</html>');gets++;await hold;res.end(bytes)});
 const src=await listen(source),p=createServer(),port=await listen(p);await new Promise(r=>p.close(r));
 const tasks=[id,bad].map(k=>({id:k,taskId:k,model:'kling_4_5_preview',ratio:'16:9',resolution:'480P',duration:45,createdAt:Date.now(),status:'已完成',output:`http://127.0.0.1:${src}/${k===bad?'bad':'slow'}`}));
 await writeFile(join(dir,'state.json'),JSON.stringify({tasks}));
 const app=spawn(process.execPath,[join(import.meta.dirname,'../server.mjs')],{cwd:dir,windowsHide:true,stdio:'ignore',env:{...process.env,HIGGSFIELD_DATA_DIR:dir,HIGGSFIELD_WEB_PORT:String(port),HIGGSFIELD_GATEWAY_PORT:'0',HIGGSFIELD_ROOT:dir,HIGGSFIELD_DOWNLOAD_DIR:dir}});
 const gw=createGateway(key,port),gp=await listen(gw);
 t.after(async()=>{release();gw.closeAllConnections();gw.close();source.closeAllConnections();source.close();if(app.exitCode===null){const wait=once(app,'exit');app.kill();await wait}await rm(dir,{recursive:true,force:true,maxRetries:3})});
 const get=(path,headers={})=>fetch('http://127.0.0.1:'+gp+path,{headers:{authorization:'Bearer '+key,...headers},signal:AbortSignal.timeout(4000)});
 const path='/v1/videos/video_'+id,frame='/api/v1/videos/'+id;
 for(let n=0;n<60;n++){const r=await get('/v1/models');await r.body.cancel();if(r.ok)break;await sleep(80)}
 const first=await(await get(path)).json();assert.equal(first.status,'in_progress');assert.equal(first.content_available,false);
 assert.equal((await(await get(frame)).json()).status,'in_progress');assert.equal((await get(path+'/content')).status,409);
 release();let v;for(let n=0;n<40;n++){v=await(await get(path)).json();if(v.status==='completed')break;await sleep(60)}
 assert.equal(v.status,'completed');assert.equal(v.content_available,true);assert.equal(gets,1);
 const r=await get(path+'/content',{Range:'bytes=0-63'});assert.equal(r.status,206);assert.equal(r.headers.get('content-range'),`bytes 0-63/${bytes.length}`);assert.deepEqual(Buffer.from(await r.arrayBuffer()),bytes.subarray(0,64));
 const full=await get(frame+'/file');assert.equal(full.status,200);assert.deepEqual(Buffer.from(await full.arrayBuffer()),bytes);
 const invalid='/v1/videos/video_'+bad;await get(invalid);await sleep(100);assert.equal((await(await get(invalid)).json()).status,'in_progress');assert.equal((await get(invalid+'/content')).status,409);
});
