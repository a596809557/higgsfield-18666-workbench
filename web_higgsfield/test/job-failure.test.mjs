import test from "node:test";
import assert from "node:assert/strict";
import {generationFailure,videoError} from "../job-failure.mjs";
const generic="Kling 4.5 Preview 生成失败。请重试。";
const row={status:"生成失败",taskId:"job-test",error:generic};
test("retains only a generic explanation when the model does not give a reason",()=>{
  const f=generationFailure({status:"failed",meta:{fail_reason:generic}},0);
  assert.equal(f.message,generic);assert.equal(f.specific,false);
  assert.equal(f.provider_code,undefined);
  assert.equal(videoError(row).message,generic);
  assert.equal(videoError({...row,failure:f}).provider_status,"failed");
  assert.equal(videoError({...row,failure:f}).code,"task_failed");
});
test("specific nested reason and provider code supersede boilerplate",()=>{
  const f=generationFailure({status:"FAILED",meta:{fail_reason:generic},error:{detail:{message:"Unsupported frame size",code:"invalid_dimensions"}}});
  assert.equal(f.message,"Unsupported frame size");
  assert.equal(f.provider_code,"invalid_dimensions");assert.equal(f.specific,true);
  const nested=generationFailure({status:"error",meta:{fail_reason:{code:503,message:"Render unavailable"}}});
  assert.equal(nested.message,"Render unavailable");assert.equal(nested.provider_code,"503");
});
test("a failed job is distinct from pending, successful, rejected or flagged work",()=>{
  for(const status of ["queued","in_progress","completed","unknown","success"]) assert.equal(generationFailure({status,error:"not terminal"}),null);
  assert.match(generationFailure({status:"nsfw"}).message,/NSFW/);
  for(const status of ["rejected","blocked","cancelled","canceled","error","fail"]) {
    const f=generationFailure({status});assert.equal(f.provider_status,status);assert.equal(f.specific,false);
    assert.doesNotMatch(f.message,/NSFW/);
  }
});
test("never pass raw legacy logs, account info, paths or links through to the API",()=>{
  const f=generationFailure({status:"failed",meta:{fail_reason:"Check a@example.test at https://example.test/signed?q=private"},
    error:{code:"sk-this-is-a-credential"},prompt:"private prompt",debug:"local path"});
  assert.doesNotMatch(JSON.stringify(f),/private|example\.test|sk-this|local path/);
  for(const message of ["Authorization: Bearer private","C:\\Users\\private\\file","cookie=private","<html>private</html>","{\"detail\":\"private\"}"]){
    assert.doesNotMatch(generationFailure({status:"failed",message}).message,/private/);
    assert.doesNotMatch(videoError({status:"提交失败",error:message}).message,/private/);
  }
  assert.equal(videoError({status:"提交失败",error:"private diagnostic"}).message,"任务失败，请在本机工作台查看详情。");
});
test("explicit local upload and busy failures describe their own phase",()=>{
  assert.equal(videoError({error:"图片 2/2 上传异常（HTTP 520），已重试 9 次，未提交生成。"}).stage,"upload");
  assert.equal(videoError({error:"已重试 3 次，平台仍繁忙。已停止自动提交。"}).stage,"submission");
});
