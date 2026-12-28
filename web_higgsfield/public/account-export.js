import {zipFiles} from "./account-zip.js";

function download(name,blob) {
  const link=document.createElement("a");
  const url=URL.createObjectURL(blob);
  try {
    link.href=url;
    link.download=name;
    link.hidden=true;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),60000);
  }
}

function uniqueNames(files) {
  const used=new Set();
  return files.map((file,index)=>{
    const raw=String(file.name||`account-${index+1}.json`).replace(/[\\/\0]/g,"_");
    const base=/\.json$/i.test(raw)?raw:raw+".json";
    let name=base, suffix=2;
    while(used.has(name.toLowerCase())) {
      name=base.replace(/\.json$/i,`-${suffix++}.json`);
    }
    used.add(name.toLowerCase());
    return {...file,name};
  });
}

export function backupArtifact(files,date=new Date()) {
  if(!Array.isArray(files)||!files.length) throw new Error("没有可导出的账号。");
  const clean=uniqueNames(files.map(file=>({
    name:file?.name,
    text:typeof file?.text==="string"?file.text:"",
  })));
  if(clean.length===1) {
    return {name:clean[0].name,blob:new Blob([clean[0].text],{type:"application/json;charset=utf-8"})};
  }
  const stamp=date.toISOString().replace(/[-:]/g,"").replace(/\.\d+Z$/,"Z");
  return {name:`higgsfield-account-backup-${clean.length}-${stamp}.zip`,blob:zipFiles(clean,date)};
}

export async function downloadAccountBackups(api,jsonBody,accounts) {
  const ids=accounts.map(account=>account.id);
  const options=jsonBody({ids});
  options.headers["X-Workbench-Action"]="account-export";
  const result=await api("/api/accounts/export",options);
  const {name,blob}=backupArtifact(result.files);
  download(name,blob);
  return {count:result.files.length,name,exact:result.files.filter(f=>f.exact).length};
}
