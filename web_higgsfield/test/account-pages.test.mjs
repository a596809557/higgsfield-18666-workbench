import test from "node:test";
import assert from "node:assert/strict";
import {accountPage,pageNumbers} from "../public/account-panel.js";

const rows = Array.from({length:17},(_,i)=>({
  id:i+1, email:"name"+(i+1)+"@example.test", addedAt:100+i, name:i<7?"old-group.txt":"batch.json",
  source:i%3===0?"firefox":i%3===1?"official":"import",freeCheckedAt:300-i,
}));
const ids=p=>p.rows.map(r=>r.id);
test("all sources share a newest-first sequence; paging never mutates the account pool",()=>{
  const one=accountPage(rows,"",1,10), two=accountPage(rows,"",2,10);
  assert.deepEqual(ids(one),[17,16,15,14,13,12,11,10,9,8]);
  assert.deepEqual(ids(two),[7,6,5,4,3,2,1]);
  assert.deepEqual([one.first,one.last,one.total,two.first,two.last],[1,10,17,11,17]);
  assert.equal(rows[0].id,1);
  const refreshed=rows.map(r=>({...r,freeCheckedAt:900+r.id,credits:99})).reverse();
  assert.deepEqual(ids(accountPage(refreshed,"",2,10)),ids(two));
});
test("filter searches all pages by email and file name, case-insensitively",()=>{
  assert.deepEqual(ids(accountPage(rows,"  OLD-GROUP  ",1,5)),[7,6,5,4,3]);
  assert.deepEqual(ids(accountPage(rows,"NAME2@",1,5)),[2]);
  const empty=accountPage(rows,"absent",4,5);
  assert.deepEqual([empty.first,empty.last,empty.total,empty.page],[0,0,0,1]);
});
test("last deletion clamps page, exact multiples, empty lists and page sizes work",()=>{
  for(const size of [5,10,20,50]){
    const items=Array.from({length:size+1},(_,id)=>({id,addedAt:id}));
    assert.equal(accountPage(items,"",2,size).rows.length,1);
    const after=accountPage(items.slice(1),"",2,size);
    assert.deepEqual([after.page,after.pages,after.rows.length],[1,1,size]);
  }
  assert.equal(accountPage([],"",8,10).rows.length,0);
});
test("newly added appears first, missing timestamps last; identical milliseconds prefer later append",()=>{
  const records=[{id:1,addedAt:0},{id:2,addedAt:300},{id:3,addedAt:300},{id:4,addedAt:"2026-01-01T00:00:00Z"}];
  assert.deepEqual(ids(accountPage(records,"",1,10)),[4,3,2,1]);
});
test("large page counts have bounded navigation with first, last and active pages",()=>{
  for(let p=1;p<=150;p++){
    const numbers=pageNumbers(p,150);
    assert.ok(numbers.length<=7 && numbers.includes(p) && numbers[0]===1 && numbers.at(-1)===150);
  }
  assert.deepEqual(pageNumbers(1,2),[1,2]);
});
