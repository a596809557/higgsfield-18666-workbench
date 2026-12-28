import test from "node:test";
import assert from "node:assert/strict";
import {EXTRA_MODELS,buildExtraPayload,isImageTask,outputFileType} from "../model-extras.mjs";

const image = id => ({role:"image",data:{id,type:"media_input"}});
const video = id => ({role:"video",data:{id,type:"video_input"}});

test("v46 extra model definitions retain distinct output types",()=>{
  assert.deepEqual(Object.keys(EXTRA_MODELS),[
    "animation_studio_video","hf_mult_motion_control","muse_image_2_0"]);
  assert.equal(EXTRA_MODELS.muse_image_2_0.output,"image");
  assert.equal(isImageTask({model:"muse_image_2_0"}),true);
  assert.equal(isImageTask({model:"animation_studio_video"}),false);
});

test("Anime Studio maps references and optional controls to its own endpoint",()=>{
  const result=buildExtraPayload({model:"animation_studio_video",resolution:"480P",
    ratio:"16:9",duration:"5",animeStyle:"retro90",animeFps:24},"prompt",[image("a")]);
  assert.equal(result.path,"animation_studio_video");
  assert.equal(result.payload.params.medias[0].role,"reference");
  assert.deepEqual(result.payload.params.style,{source:"higgsfield",id:"retro90"});
  assert.equal(result.payload.params.duration,5);
  assert.throws(()=>buildExtraPayload({model:"animation_studio_video",resolution:"480P"},
    "prompt",[video("v")]),/不支持视频/);
});

test("Genjutsu requires a video and image and chooses motion or replacement endpoint",()=>{
  const task={model:"hf_mult_motion_control",resolution:"720P",ratio:"9:16",genjutsuMode:"motion"};
  const motion=buildExtraPayload(task,"prompt",[image("i"),video("v")]);
  assert.equal(motion.path,"hf_mult_motion_control");
  assert.deepEqual(motion.payload.params.medias.map(m=>m.role),["image","video"]);
  const replace=buildExtraPayload({...task,genjutsuMode:"replace"},"replace object",[image("i"),video("v")]);
  assert.equal(replace.path,"ai_influencer_replace_object");
  assert.throws(()=>buildExtraPayload(task,"",[image("i")]),/需要 1 个参考视频/);
});

test("Muse Image uses the reference 1K/2K dimensions and image output signatures",()=>{
  const payload=buildExtraPayload({model:"muse_image_2_0",resolution:"2K",ratio:"16:9"},
    "a street",[image("i")]);
  assert.equal(payload.path,"muse_image_2_0");
  assert.deepEqual([payload.payload.params.width,payload.payload.params.height],[2736,1536]);
  assert.equal(payload.payload.params.medias[0].role,"image");
  assert.throws(()=>buildExtraPayload({model:"muse_image_2_0",resolution:"2K",ratio:"16:9"},
    "prompt",[video("v")]),/只支持/);
  const png=Buffer.concat([Buffer.from("89504e470d0a1a0a","hex"),Buffer.alloc(8)]);
  const mp4=Buffer.concat([Buffer.alloc(4),Buffer.from("ftyp"),Buffer.alloc(8)]);
  assert.equal(outputFileType(png,{model:"muse_image_2_0"}).contentType,"image/png");
  assert.equal(outputFileType(mp4,{model:"muse_image_2_0"}),null);
  assert.equal(outputFileType(mp4,{model:"kling_4_5_preview"}).contentType,"video/mp4");
});
