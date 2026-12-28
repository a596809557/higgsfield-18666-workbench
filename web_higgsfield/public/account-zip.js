// Small, uncompressed UTF-8 ZIP for locally generated JSON entries.
// One browser download even when an export spans several pages.
const encoder=new TextEncoder();

function crc32(bytes) {
  let crc=0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for(let bit=0;bit<8;bit++) crc=(crc>>>1)^((crc&1) ? 0xedb88320 : 0);
  }
  return (crc^0xffffffff)>>>0;
}

export function zipFiles(files,date) {
  if (files.length>65535) throw new Error("账号过多，请缩小导出范围。");
  const local=[], central=[];
  const time=(date.getHours()<<11)|(date.getMinutes()<<5)|(date.getSeconds()>>1);
  const day=((date.getFullYear()-1980)<<9)|((date.getMonth()+1)<<5)|date.getDate();
  let offset=0, directorySize=0;
  for (const file of files) {
    const name=encoder.encode(file.name), data=encoder.encode(file.text);
    if (name.length>65535 || /[\\/\0]/.test(file.name)) throw new Error("无效的文件名。");
    const header=new Uint8Array(30), h=new DataView(header.buffer);
    h.setUint32(0,0x04034b50,true);
    h.setUint16(4,20,true);
    h.setUint16(6,0x800,true);
    h.setUint16(10,time,true);
    h.setUint16(12,day,true);
    h.setUint32(14,crc32(data),true);
    h.setUint32(18,data.length,true);
    h.setUint32(22,data.length,true);
    h.setUint16(26,name.length,true);
    const record=new Uint8Array(46), c=new DataView(record.buffer);
    c.setUint32(0,0x02014b50,true);
    c.setUint16(4,20,true);
    record.set(header.subarray(4),6);
    c.setUint32(42,offset,true);
    local.push(header,name,data);
    central.push(record,name);
    directorySize+=record.length+name.length;
    offset+=header.length+name.length+data.length;
    if(offset+directorySize>0xffffffff) throw new Error("文件太大，请缩小导出范围。");
  }
  const end=new Uint8Array(22), e=new DataView(end.buffer);
  e.setUint32(0,0x06054b50,true);
  e.setUint16(8,files.length,true);
  e.setUint16(10,files.length,true);
  e.setUint32(12,directorySize,true);
  e.setUint32(16,offset,true);
  return new Blob([...local,...central,end],{type:"application/zip"});
}
