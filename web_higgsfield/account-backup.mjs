import {createHash} from "node:crypto";
import path from "node:path";

function safeName(value) {
  const base=path.basename(String(value||"")).replace(/[\u0000-\u001f<>:"/\\|?*]/g,"_").trim();
  return base.slice(0,180);
}

export function rememberImport(text,name,isJson,at=new Date()) {
  const body=String(text??"");
  const original=safeName(name);
  return {
    name:original || (isJson ? "account.json" : "account.txt"),
    format:isJson ? "json" : "txt",
    text:body,
    sha256:createHash("sha256").update(body,"utf8").digest("hex"),
    savedAt:at.toISOString(),
  };
}

function publicCookies(cookies) {
  return (Array.isArray(cookies)?cookies:[]).filter(item=>item?.name).map(item=>({
    name:String(item.name),
    value:String(item.value??""),
    domain:String(item.domain||".higgsfield.ai"),
    path:String(item.path||"/"),
  }));
}

function fallbackName(account) {
  const email=String(account.email||"account").replace(/[^\p{L}\d.@_+-]/gu,"_").slice(0,120);
  return "account-"+email+".json";
}

function generated(account) {
  const data={
    email:String(account.email||""),
    cookies:publicCookies(account.cookies),
  };
  if(account.freeGensMap && typeof account.freeGensMap==="object") data.free_gens=account.freeGensMap;
  return JSON.stringify(data,null,2)+"\n";
}

export function exportAccountBackup(account) {
  const source=account?.importSource;
  if(source?.format==="json" && typeof source.text==="string") {
    try {
      JSON.parse(source.text.replace(/^\uFEFF/,""));
      const name=safeName(source.name);
      return {
        name:/\.json$/i.test(name)?name:name+".json",
        text:source.text,
        exact:true,
        originalFormat:"json",
        sha256:createHash("sha256").update(source.text,"utf8").digest("hex"),
      };
    } catch {}
  }
  const text=generated(account||{});
  return {
    name:fallbackName(account||{}),
    text,
    exact:false,
    originalFormat:source?.format==="txt" ? "txt" : null,
    sha256:createHash("sha256").update(text,"utf8").digest("hex"),
  };
}
