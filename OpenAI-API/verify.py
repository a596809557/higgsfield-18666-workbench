"""Run from OpenAI-API. Only copied code and synthetic state are used."""
from pathlib import Path
from contextlib import ExitStack
import json, os, shutil, socket, subprocess, tempfile, time
from hashlib import sha256
from uuid import uuid4
import httpx, openai

base = Path(__file__).resolve().parent
root = base.parent
node = root / "node" / "node.exe"
if not node.is_file():
    node = Path(shutil.which("node") or "node")
def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]

def server(stack, cmd, cwd, env):
    p = subprocess.Popen(cmd, cwd=cwd, env=env, stdout=subprocess.DEVNULL,
                         creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    def stop():
        if p.poll() is None:
            p.terminate()
        p.wait(timeout=10)
    stack.callback(stop)
    return p

def ready(p, url):
    for _ in range(80):
        if p.poll() is not None:
            raise RuntimeError("Local verification process stopped")
        try:
            return httpx.get(url, timeout=5, trust_env=False).status_code
        except httpx.ConnectError:
            time.sleep(0.1)
    raise RuntimeError("Local verification timeout")

def put(directory, name, data):
    (directory / name).write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")

with tempfile.TemporaryDirectory(prefix="hf-openai-check-") as folder, ExitStack() as stack:
    staging = Path(folder)
    upstream, example = staging / "web_higgsfield", staging / "OpenAI-API"
    example.mkdir()
    (upstream / "public").mkdir(parents=True)
    for src in [*(root/"web_higgsfield").glob("*.mjs"),root/"web_higgsfield"/"package.json",
                root/"web_higgsfield"/"public"/"video-summary.js",base/"gateway.mjs",base/"frame.mjs"]:
        dest = staging / src.relative_to(root)
        shutil.copyfile(src, dest)
        assert sha256(src.read_bytes()).digest() == sha256(dest.read_bytes()).digest()
    print("Copied service and gateway hashes match. Python SDK", openai.__version__)
    db = staging / "fixture"
    db.mkdir()
    uid = "firefox:" + str(uuid4())
    put(db, "firefox-accounts.json", [dict(id=uid, email="fixture@example.com", addedAt=1700000000000,
        freeCheckedAt="2026-01-01T00:00:00Z", freeGensMap={"cameo":2,"happy_wan":0,"muse_image_2_0":3})])
    video_bytes = b"synthetic-content-for-stream-check"
    (db/"fixture.mp4").write_bytes(video_bytes)
    completed, manual, failed = (str(uuid4()) for _ in range(3))
    templ = dict(model="muse_video_2_0", createdAt=1700000000000, duration="4", ratio="16:9", resolution="720P")
    put(db,"state.json",dict(tasks=[
        dict(templ,id=completed, status="已完成", output="fixture",localOutput=str(db/"fixture.mp4")),
        dict(templ,id=manual,status="官网已完成", execution="firefox"),
        dict(templ,id=failed,status="提交失败",error="private diagnostic")]))
    port=free_port()
    env={k:v for k,v in os.environ.items() if not k.startswith(("HIGGSFIELD_", "HF_"))}
    env.update(HIGGSFIELD_WEB_PORT=str(port),HIGGSFIELD_DATA_DIR=str(db),HIGGSFIELD_DOWNLOAD_DIR=str(db))
    app=server(stack,[node,"server.mjs"],upstream,env)
    native=f"http://127.0.0.1:{port}"
    assert ready(app,native+"/v1/models")==404
    print("Original GET /v1/models -> 404")
    local=free_port()
    key=uuid4().hex
    code="import {createGateway} from './gateway.mjs';createGateway(process.env.HF_LOCAL_API_KEY,"+str(port)+").listen("+str(local)+",'127.0.0.1');"
    gw=server(stack,[node,"--input-type=module","-e",code],example,{**env,"HF_LOCAL_API_KEY":key})
    url=f"http://127.0.0.1:{local}/v1"
    assert ready(gw,url+"/models")==401
    print("Gateway GET /models without key -> 401")
    api=stack.enter_context(httpx.Client(base_url=url+"/",headers={"Authorization":"Bearer "+key},trust_env=False,timeout=25))
    client=stack.enter_context(openai.OpenAI(api_key=key,base_url=url,max_retries=0,http_client=httpx.Client(trust_env=False)))
    models=[m.id for m in client.models.list()]
    assert "muse_video_2_0" in models and len(models)==6
    print("SDK models.list ->",models)
    q=api.get("higgsfield/quotas").json()
    assert q["total"]==2 and q["count"]==1 and q["models"][-1]["remaining"]==0
    accounts=api.get("higgsfield/accounts").json()
    assert accounts["data"][0]["id"]==uid and "fixture@example.com" not in str(accounts)
    print("Extension endpoints -> 200, zero retained, image quota excluded, masked account")
    chat={"model":"muse_video_2_0","messages":[{"role":"system","content":"a"},{"role":"user","content":"晨光下的湖面"}]}
    result=client.chat.completions.create(**chat,extra_body={"seconds":"4","size":"1280x720"})
    assert result.choices[0].finish_reason=="stop" and result.video_id in result.choices[0].message.content
    print("SDK chat.completions.create -> chat.completion, video_id present")
    chunks=list(client.chat.completions.create(**chat,stream=True))
    assert len(chunks)==3 and chunks[-1].choices[0].finish_reason=="stop"
    assert chunks[1].video_id in chunks[1].choices[0].delta.content
    print("SDK SSE -> 3 chunks, finish_reason=stop")
    v=client.videos.create(model="muse_video_2_0",prompt="海边的松树",seconds="4",size="720x1280")
    assert v.status=="queued" and v.requires_action=="confirm_in_workbench"
    assert client.videos.retrieve(v.id).size=="720x1280"
    print("SDK videos.create (form), videos.retrieve -> queued, confirm_in_workbench")
    post={"model":"muse_video_2_0","prompt":"海边的松树","execution":"firefox","account_id":uid}
    created=api.post("videos",json=post)
    assert created.status_code==200 and created.json()["status"]=="queued"
    print("JSON POST /videos -> 200, Firefox draft")
    path=lambda i:"videos/video_"+i
    assert api.get("videos/"+v.id+"/content").status_code==409
    assert api.get(path(manual)).json()["content_available"] is False
    assert api.get(path(manual)+"/content").status_code==409
    assert api.get(path(failed)).json()["error"]["code"]=="task_failed"
    assert api.get(path(str(uuid4()))).status_code==404
    assert client.videos.download_content("video_"+completed).read()==video_bytes
    print("SDK download_content -> exact fixture bytes, missing content -> 409, missing job -> 404")
    for patch, status in [({"seconds":"3"},400),({"model":"sora-2"},404),({"size":"123x456"},400),
                          ({"execution":"credits"},400),({"model":"cameo"},400),({"prompt":""},400),({"input_reference":{}},400)]:
        response=api.post("videos",json={**post,**patch})
        assert response.status_code==status and response.json()["error"]["type"]=="invalid_request_error"
    assert api.post("chat/completions",json={**chat,"messages":[]}).status_code==400
    assert api.get("models",headers={"Origin":"https://example.org"}).status_code==403
    assert api.post("videos",content=b"{}",headers={"Content-Type":"text/plain"}).status_code==415
    assert api.post("videos",json={"prompt":"x"*262144}).status_code==413
    assert api.post("responses",json={}).status_code==404
    print("Invalid inputs, unknown routes, cross-origin and limits -> 400/403/404/413/415")
    tasks=json.loads((db/"state.json").read_text(encoding="utf8"))["tasks"][3:]
    assert len(tasks)==4 and all(t["status"]=="待提交" and not t.get("taskId") for t in tasks)
    assert tasks[0]["prompt"]=="晨光下的湖面" and tasks[0]["ratio"]=="16:9"
    assert tasks[-1]["accountId"]==uid and tasks[-1]["execution"]=="firefox"
    print("Verified 4 local drafts; no remote generation, upload or external account.")
    request=json.loads((base/"request.json").read_text(encoding="utf8"))
    assert url.startswith("http://127.0.0.1:") and local not in (18666,18667)
    if os.name == "nt":
        shell=shutil.which("pwsh.exe") or "powershell.exe"
        ps="""$ErrorActionPreference='Stop'
$base=$env:HF_TEST_BASE
$headers=@{ Authorization="Bearer $env:HF_LOCAL_API_KEY" }
$reply=Invoke-RestMethod "$base/chat/completions" -Method Post -Headers $headers -ContentType 'application/json' -InFile '.\\request.json'
$id=$reply.video_id
if ((Invoke-RestMethod "$base/videos/$id" -Headers $headers).requires_action -ne 'confirm_in_workbench') { throw 'Invalid draft state' }
$other=curl.exe -sS "$base/chat/completions" -H "Authorization: Bearer $env:HF_LOCAL_API_KEY" -H "Content-Type: application/json" --data-binary '@request.json' | ConvertFrom-Json
if (!$other.video_id -or $other.video_id -eq $id) {throw 'curl response did not contain a new ID'}
"""
        subprocess.run([shell,"-NoProfile","-NonInteractive","-Command",ps],env={**env,"HF_TEST_BASE":url,"HF_LOCAL_API_KEY":key},
                       cwd=base,check=True,timeout=35)
        new_tasks=json.loads((db/"state.json").read_text(encoding="utf8"))["tasks"][7:]
        assert len(new_tasks)==2 and all(t["prompt"]==request["messages"][0]["content"] and t["status"]=="待提交" for t in new_tasks)
        print("PowerShell and curl.exe request.json -> two extra local drafts, UTF-8 text matches")
    app.terminate()
    app.wait(timeout=10)
    assert api.get("models").status_code==502
    print("Unavailable upstream -> 502")
print("PASS: temporary copies removed; original service and personal data untouched.")
