import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { localKeyManager } from "../local-key.mjs";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "workbench-local-key-"));
  const upstream = createServer((req,res) => {
    assert.equal(req.url, "/api/state");
    assert.equal(req.headers.authorization, undefined);
    res.end(JSON.stringify({ models: { cameo: {} } }));
  });
  const blocker = createServer();
  for (const s of [upstream, blocker]) {
    s.listen(0, "127.0.0.1");
    await once(s,"listening");
  }
  const port = blocker.address().port;
  const release = () => new Promise(resolve => blocker.close(resolve));
  const make = () => {
    const manager = localKeyManager(dir, upstream.address().port, port);
    t.after(() => manager.close());
    return manager;
  };
  t.after(async () => {
    upstream.close();
    if (blocker.listening) await release();
    await rm(dir, {recursive:true,force:true});
  });
  const query = async key => {
    const r = await fetch("http://127.0.0.1:" + port + "/v1/models", {
      headers: { authorization: "Bearer " + key, connection: "close" },
    });
    await r.text();
    return r.status;
  };
  return { make, query, release, file:join(dir,"gateway-key.json") };
}

test("the local key survives restarting, rotates immediately and revokes access", async t => {
  const { make, query, release, file } = await fixture(t);
  await release();
  const first = make();
  await first.restore();
  assert.equal(first.status().enabled,false);
  const a = await first.change("create",null);
  assert.equal(a.online,true);
  assert.equal(await query(a.key),200);
  assert.equal(await query("wrong"),401);
  const config = await readFile(file,"utf8");
  assert.ok(!config.includes(a.key));
  assert.ok(!JSON.stringify(first.status()).includes(a.key));
  assert.ok(!("digest" in first.status()));
  assert.equal(first.status().suffix,a.key.slice(-4));
  first.close();
  const second = make();
  await second.restore();
  assert.equal(await query(a.key),200);
  const b = await second.change("rotate",a.version);
  assert.notEqual(b.key,a.key);
  assert.equal(await query(a.key),401);
  assert.equal(await query(b.key),200);
  await assert.rejects(second.change("revoke",a.version),{status:409});
  await assert.rejects(second.change("create",b.version),{status:409});
  assert.equal(await query(b.key),200);
  await second.change("revoke",b.version);
  assert.equal(second.status().online,false);
  await assert.rejects(readFile(file),{code:"ENOENT"});
  const last=make();
  await last.restore();
  assert.equal(last.status().enabled,false);
  const c = await last.change("create",null);
  assert.equal(await query(b.key),401);
  assert.equal(await query(c.key),200);
});

test("port conflict never overwrites a key and can be retried", async t => {
  const {make,release,query,file}=await fixture(t);
  const manager=make();
  await assert.rejects(manager.change("create",null),{status:409});
  assert.equal(manager.status().enabled,false);
  await assert.rejects(readFile(file),{code:"ENOENT"});
  await release();
  const attempts = await Promise.allSettled([manager.change("create",null),manager.change("create",null)]);
  assert.equal(attempts.filter(a=>a.status==="fulfilled").length,1);
  assert.equal(await query(attempts.find(a=>a.status==="fulfilled").value.key),200);
});

test("corrupt local key configuration is not overwritten", async t => {
  const {make,file}=await fixture(t);
  await writeFile(file,"{invalid");
  const manager=make();
  await manager.restore();
  assert.equal(manager.status().unavailable,true);
  await assert.rejects(manager.change("create",null),{status:409});
  assert.equal(await readFile(file,"utf8"),"{invalid");
});
