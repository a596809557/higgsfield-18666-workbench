import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {rememberImport,exportAccountBackup} from "../account-backup.mjs";
import {backupArtifact} from "../public/account-export.js";

const cookie=(value="credential")=>({name:"__session",value,domain:".higgsfield.ai",path:"/"});
const account=(extra={})=>({email:"one@example.test",cookies:[cookie()],freeGensMap:{kling:2,zero:0},
  session_jwt:"duplicate-secret",workspace_id:"internal",...extra});

test("an imported JSON is preserved byte-for-byte and exported under its original name",()=>{
  const text='﻿{\r\n  "email": "one@example.test",\r\n  "cookies": [{"name":"__session","value":"credential"}]\r\n}\r\n';
  const source=rememberImport(text,"original account.JSON",true,new Date(0));
  const out=exportAccountBackup(account({importSource:source}));
  assert.equal(out.name,"original account.JSON");
  assert.equal(out.text,text);
  assert.equal(out.exact,true);
  assert.equal(out.originalFormat,"json");
  assert.equal(out.sha256,createHash("sha256").update(text).digest("hex"));
  assert.equal(source.sha256,out.sha256);
});

test("TXT content is retained internally but exported as an import-compatible JSON",()=>{
  const txt="# Netscape HTTP Cookie File\n.higgsfield.ai\tTRUE\t/\tTRUE\t0\t__session\tcredential\n";
  const out=exportAccountBackup(account({importSource:rememberImport(txt,"cookies.txt",false)}));
  assert.equal(out.exact,false);
  assert.equal(out.originalFormat,"txt");
  assert.equal(out.name,"account-one@example.test.json");
  const parsed=JSON.parse(out.text);
  assert.equal(parsed.email,"one@example.test");
  assert.deepEqual(parsed.cookies,[cookie()]);
  assert.deepEqual(parsed.free_gens,{kling:2,zero:0});
  assert.equal(parsed.session_jwt,undefined);
  assert.equal(parsed.workspace_id,undefined);
});

test("accounts imported before source retention still get compatible JSON",()=>{
  const out=exportAccountBackup(account());
  assert.equal(out.originalFormat,null);
  assert.equal(out.exact,false);
  assert.equal(JSON.parse(out.text).cookies[0].value,"credential");
});

test("source names cannot escape the download and malformed remembered JSON falls back",()=>{
  const bad=account({importSource:rememberImport("not json","../../escape.json",true)});
  const out=exportAccountBackup(bad);
  assert.equal(out.exact,false);
  assert.equal(out.name,"account-one@example.test.json");
  assert.doesNotMatch(out.name,/[\\/]/);
  assert.equal(rememberImport("x","C:\\temp\\cookies.txt",false).name,"cookies.txt");
});

test("one backup downloads as JSON; several are unique JSON entries in a ZIP",async()=>{
  const one=backupArtifact([{name:"same.json",text:'{"a":1}'}],new Date(0));
  assert.equal(one.name,"same.json");
  assert.equal(await one.blob.text(),'{"a":1}');
  const many=backupArtifact([{name:"same.json",text:'{"a":1}'},{name:"same.json",text:'{"a":2}'}],
    new Date("2026-12-25T00:00:00Z"));
  assert.match(many.name,/backup-2-20261225T000000Z\.zip$/);
  const bytes=Buffer.from(await many.blob.arrayBuffer());
  assert.equal(bytes.readUInt32LE(0),0x04034b50);
  assert.equal(bytes.readUInt32LE(bytes.length-22),0x06054b50);
  assert.match(bytes.toString(),/same\.json/);
  assert.match(bytes.toString(),/same-2\.json/);
});
