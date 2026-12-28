# Higgsfield API 调用指南

将 OpenAI 客户端接到本机 18666 视频工作台。可查询模型和额度、自动提交免费生成任务，或按任务 ID 读取状态并下载已有视频。

**调用边界**　默认 `execution=import` 时，创建请求会立即进入本地调度队列，自动使用已核实的文件导入账号免费次数，无需逐条点击「提交」，不会改用积分。返回的是任务回执，不会立即返回视频。显式选择 `firefox`、`web` 或 `credits` 仍需人工确认。

## 01　连接与首次调用

| 配置项 | 填写内容 |
| --- | --- |
| 工作台 | [http://127.0.0.1:18666/](http://127.0.0.1:18666/)　原生接口以 `/api` 开头 |
| Base URL | `http://127.0.0.1:18667/v1`　在工作台生成密钥后自动启动 |
| API Key | 在[API 密钥](http://127.0.0.1:18666/#/api-key)页面生成并复制 |
| 接口模式 | OpenAI Chat Completions。客户端若自动补 `/v1`，只填 `http://127.0.0.1:18667` |
| 示例模型 | `muse_video_2_0` |
| 客户端自动重试 | 建议设为 `0`，避免创建重复生成任务。FRAME 接口支持 `Idempotency-Key` |

### 在网页生成密钥

1. 启动本机工作台，在顶部菜单进入 [API 密钥](http://127.0.0.1:18666/#/api-key)，点击「生成密钥」。
2. 看到「服务运行中」后，点击「复制密钥」，立即保存到可信客户端的 API Key 栏。无需包含 `Bearer ` 前缀。点击「复制地址」即可获得 Base URL。
3. 完整密钥只在本次生成后提供。离开页面、刷新或点击「已保存，关闭显示」后，页面只保留末四位。若遗失，请点击「重新生成」并同步更新各客户端。

服务保留一把有效密钥。重启工作台后自动恢复。重新生成会立即使旧密钥失效，撤销会停止本机兼容服务。如果 18667 被独立启动的旧网关占用，请先关闭那个网关，再回到页面重试。无需再单独启动 `gateway.mjs`。

### 可选的只读检查

桌面客户端完成上述设置即可使用。要执行文档里的 PowerShell 和 Python 示例，可在 `OpenAI-API` 目录打开 PowerShell，粘贴刚才保存的密钥。下方命令只查询模型。

```powershell
Set-Location '.\OpenAI-API'
$base = 'http://127.0.0.1:18667/v1'
$inputKey = Read-Host '输入网页生成的本机密钥' -AsSecureString
$env:HF_LOCAL_API_KEY = [Net.NetworkCredential]::new('', $inputKey).Password
$inputKey.Dispose()
$headers = @{ Authorization = "Bearer $env:HF_LOCAL_API_KEY" }
(Invoke-RestMethod "$base/models" -Headers $headers).data.id
```

看到模型列表即连接成功。后续示例沿用该窗口的变量。结束后关闭该 PowerShell 窗口，或清除本次客户端变量。不要把密钥发到聊天或日志里。

### 创建第一条任务

下面的命令把随附的 `request.json` 提交一次。文件使用 UTF-8，可直接编辑其中的提示词。默认采用工作台的文件账号分配方式。只有 Firefox 或官方账号时，先看第 05 节。

```powershell
$reply = Invoke-RestMethod "$base/chat/completions" -Method Post -Headers $headers -ContentType 'application/json' -InFile '.\request.json'
$reply.choices[0].message.content
$id = $reply.video_id
Invoke-RestMethod "$base/videos/$id" -Headers $headers
```

请在[任务工作台](http://127.0.0.1:18666/#/)查看自动调度状态。`queued` 且没有 `requires_action` 表示已入队，无须再点「提交」。只想验证连接时，请执行上面的只读检查；创建示例会消耗可用免费次数。

### 清除客户端变量

```powershell
Remove-Item Env:HF_LOCAL_API_KEY
Remove-Variable headers
```

以上命令不会让密钥失效。若要停用，请在工作台的「API 密钥」页面点击「撤销密钥」。已创建的任务仍保留。

## 02　接口与兼容范围

以下路径都相对于 Base URL。所有请求都要带 `Authorization: Bearer <本机密钥>`。推荐使用 `Content-Type: application/json`。只允许本机客户端和同源请求，未启用浏览器跨域访问。

| 方法 | 路径 | 返回内容 |
| --- | --- | --- |
| GET | `/models` | OpenAI 格式的模型列表 |
| POST | `/chat/completions` | 聊天回执或 SSE 事件流，默认每次创建并提交一条免费任务 |
| POST | `/videos` | 默认创建并提交免费任务，直接返回视频任务对象 |
| GET | `/videos/{video_id}` | 读取本地任务当前状态 |
| GET | `/videos/{video_id}/content` | 取得已有的 MP4 文件 |
| GET | `/higgsfield/quotas` | 本地扩展，读取工作台的额度汇总 |
| GET | `/higgsfield/accounts` | 本地扩展，列出可指定的 Firefox 和官方账号 |

**兼容范围**　支持 OpenAI Models 和 Chat Completions 的上述子集。`/videos` 沿用旧版 Videos API 的对象结构，使用 Higgsfield 模型 ID。这套调用只访问本机。`/v1` 下未实现 `/responses`、工具调用、图像生成、独立文件接口或视频列表。客户端测试连接时若自动向聊天端点发消息，也会创建并提交免费生成任务。

### 字字动画视频插件（FRAME）

沿用本机已有密钥，插件地址可保留 `http://127.0.0.1:18667/v1`。插件会自动处理地址后缀。自行对接请从 `http://127.0.0.1:18667` 开始拼接下表路径，**不要再加一层 /v1**。每个请求均需 `Authorization: Bearer <本机密钥>`。

| 方法 | 路径 | 用法 |
| --- | --- | --- |
| GET | `/api/v1/me` | `videoModels` 返回本地模型 ID、分辨率和时长范围 |
| POST | `/api/v1/media` | 每次发一个文件的原始字节，设真实 `Content-Type` 和按 UTF-8 百分号编码的 `X-File-Name`。也可发送单文件 multipart 表单。成功返回 `mediaId` |
| POST | `/api/v1/videos` | 发送 JSON，`media` 为按顺序排列的 `mediaId` 数组。自动进入导入账号队列，返回 `task_id` |
| GET | `/api/v1/videos/{task_id}` | 轮询 `status`。`awaiting_confirmation` 表示需要到工作台操作，可下载时为 `completed`，失败为 `failed` |
| GET | `/api/v1/videos/{task_id}/file` | 获取 MP4。文件未就绪时返回 409 |

例如选择 `seedance_2_6`，传 `duration: 10`、`ratio: "16:9"`、`resolution: 720`、`prompt` 和七个素材 ID。单文件不超过 100 MiB，支持 PNG、JPEG、WebP、MP4、WAV、MP3 等。素材按图片、视频、音频分组，各组内保持请求顺序。Kling 仅支持 480P 图片参考，1–2 张用首尾帧，3–10 张用多图参考。

正常导入账号调用会直接返回 `queued`，保持插件运行并按任务 ID 轮询；无需点击工作台的「提交」。`queue` 和 `optimize_prompt` 可传布尔值，但不改变默认自动入队行为，也不会改写提示词。若返回失败，请检查账号免费额度及任务错误信息。

## 03　模型与参数

模型 ID 区分大小写。`size` 采用宽×高，输入时用小写英文字母 `x`。省略尺寸使用该行首个竖屏尺寸。`seconds` 默认 `"4"`，支持表内的整秒值，客户端优先传字符串。

| model | 可用时长 | size | image_ids 上限 |
| --- | --- | --- | --- |
| `kling_4_5_preview` | 3–45 秒 | `480x854` / `854x480` | 10 张；1–2 张用首尾帧，3–10 张用多图参考 |
| `muse_video_2_0` | 4–20 秒 | `720x1280` / `1280x720` | 20 张 |
| `seedance_2_6` | 4–30 秒 | `720x1280` / `1280x720` | 30 张 |
| `seedance_2_6_flash` | 4–30 秒 | `720x1280` / `1280x720` | 10 张 |
| `cameo` | 4–30 秒 | `1080x1920` / `1920x1080` | 必须 1–10 张 |
| `happy_wan` | 2–45 秒 | 上述全部 6 个尺寸 | 10 张 |
| `animation_studio_video` | 3–45 秒 | `480x854` / `854x480` / `1080x1920` / `1920x1080` | 10 张 |
| `hf_mult_motion_control` | 4–30 秒 | `480x854` / `854x480` / `720x1280` / `1280x720` | 必须 1–30 张，物体替换最多 10 张；另需 1 个参考视频 |

工作台另外支持图片模型 `muse_image_2_0`，可选 1K/2K。它不属于 `/v1/videos`，也不会出现在视频 API 的 `GET /v1/models` 中。原有两个模型 `seedance_2_6_flash` 和 `happy_wan` 为兼容历史任务保留。表中列出的是本地参数校验范围。账号可用性和实际成片规格由提交时的服务决定。Cameo 和 Genjutsu 的实际时长、比例可随参考素材变化。`GET /models` 仅列出视频 API 支持的模型，不能据此判断某个账号的免费次数。模型对象的 `created: 0` 表示没有提供发布日期。

| 参数 | 适用接口 | 规则 |
| --- | --- | --- |
| `model` | 两个 POST | 必填，选用上表 ID |
| `messages` | 聊天 | 必填数组。仅使用最后一条 `role=user` 的 `content`。支持字符串或 `type=text` 的内容块数组。不会合并系统消息与对话历史 |
| `prompt` | 视频 | 必填文本，不能全为空白，长度至多 32000 个 UTF-16 代码单元。聊天提取的文本也受此限 |
| `stream` | 聊天 | 布尔值，默认 `false`。`true` 只分段返回任务回执 |
| `seconds`、`size` | 两个 POST | 按模型表填写。聊天接口中为本地扩展字段 |
| `execution`、`account_id` | 两个 POST | 本地扩展，指定工作台提交方式和相应账号，详见第 05 节 |
| `image_ids` | 两个 POST | 本地扩展，已有图片素材 ID 的 JSON 数组。默认空数组，Cameo 必填 |
| `video_ids` | 两个 POST | 本地扩展，已有视频素材 ID 的 JSON 数组。Genjutsu 必须恰好传 1 个 |
| `genjutsu_mode` | 两个 POST | `hf_mult_motion_control` 专用。`motion`（默认，动作迁移）或 `replace`（物体替换） |

`temperature`、`top_p`、`max_tokens`、`max_completion_tokens` 在聊天请求中可传但不参与视频参数计算。`n` 只能为 `1`。其他未列出的顶层参数会被拒绝。

GET /v1/models 保留 id、object、created、owned_by。扩展字段 name、type、minDuration、maxDuration、durations（全部整数秒）、sizes（宽x高）、qualities、resolutions、ratios、referenceImage、minReferenceImages、maxReferenceImages 表示本机任务接口接受的规格。

JSON 和文本参数上限 256 KiB。POST /v1/videos 支持 multipart/form-data：使用 input_reference 上传图片，多图按顺序重复该字段，也接受 input_reference[]、image[] 和 images[]。图片支持 PNG、JPEG、WebP、BMP，合计最大 100 MiB。与 JSON 的 image_ids 二选一；不接受图片 URL。文件先存入本机工作台，再自动创建并调度免费生成任务。

```bash
curl -X POST "http://127.0.0.1:18667/v1/videos" -H "Authorization: Bearer YOUR_API_KEY" -F "model=kling_4_5_preview" -F "prompt=镜头缓慢推近" -F "seconds=10" -F "size=854x480" -F "input_reference=@start.png" -F "input_reference=@end.png"
```

## 04　Chat Completions 调用

### HTTP 请求

在 PowerShell 中也可以使用下方 cURL 命令。它和第 01 节的创建请求效果相同，选一种执行即可。

```powershell
curl.exe -sS "$base/chat/completions" -H "Authorization: Bearer $env:HF_LOCAL_API_KEY" -H "Content-Type: application/json" --data-binary '@request.json'
```

`request.json` 的内容如下。

```json
{
  "model": "muse_video_2_0",
  "messages": [
    { "role": "user", "content": "清晨的湖面，镜头沿着水面缓慢向前移动，远山被薄雾笼罩。" }
  ],
  "seconds": "4",
  "size": "1280x720",
  "stream": false
}
```

### 非流式回执

以下为格式示例。`id` 标识本次聊天返回，查询任务时请保存顶层的 `video_id`。`finish_reason=stop` 只表示回执已结束。

```json
{
  "id": "chatcmpl-78795e87-ecb4-43a0-919e-3ce254f2b9ea",
  "object": "chat.completion",
  "created": 1798000000,
  "model": "muse_video_2_0",
  "video_id": "video_f5a8bb34-674d-4e6e-b7dc-28bc93209493",
  "choices": [{
    "index": 0,
    "message": {
      "role": "assistant",
      "content": "视频任务 video_f5a8bb34-674d-4e6e-b7dc-28bc93209493 已自动入队，无需在工作台逐条点击提交。"
    },
    "finish_reason": "stop"
  }]
}
```

### Python SDK 和流式回执

本例用 `openai==2.14.0` 验证过。建议安装到虚拟环境，以下命令仍在同一个 PowerShell 中执行。`client.py` 无参数时只列模型。

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install openai==2.14.0
.\.venv\Scripts\python.exe .\client.py
```

在同一环境中运行以下 Python 示例会新增并提交一条免费任务。返回体为 `text/event-stream`，先发送角色，再发送文本，最后发送终止块和 `data: [DONE]`。进度要另行查询。

```python
import os
from openai import OpenAI

client = OpenAI(
    base_url="http://127.0.0.1:18667/v1",
    api_key=os.environ["HF_LOCAL_API_KEY"],
    max_retries=0,
    timeout=30,
)
stream = client.chat.completions.create(
    model="muse_video_2_0",
    messages=[{"role": "user", "content": "一艘木船穿过晨雾，镜头缓慢推近。"}],
    stream=True,
    extra_body={"seconds": "4", "size": "1280x720"},
)
for chunk in stream:
    video_id = chunk.video_id
    print(chunk.choices[0].delta.content or "", end="")
print("\n", video_id)
```

## 05　选择账号与查看额度

`execution` 决定提交方式。默认导入账号模式自动入队；官网生成和积分付费仍需人工确认。

| execution | account_id | 工作台下一步 |
| --- | --- | --- |
| `import`（默认） | 省略 | 自动入队并分配有该模型免费额度的文件账号；账号忙则等待，额度不可用则返回失败原因 |
| `firefox` | Firefox 记录的 `id` | 在对应 Firefox 窗口打开，核对素材与费用后手动生成 |
| `web` | 官方授权记录的 `id` | 点「去官网确认」，在官网手动生成 |
| `credits` | 官方授权记录的 `id` | 点「查价提交」，核对价格并确认。目前只支持 Kling、Muse 和 HappyWan |

### 绑定账号

`GET /higgsfield/accounts` 返回 `data[]`，包含 `id`、`source`、`status`、`email_hint`。`email_hint` 只显示邮箱开头两个字符，重名时不要凭提示猜选。`source=official` 用于 `web` 和 `credits`，`source=firefox` 用于 `firefox`。账号 ID 只在当前工作台有效。

```powershell
$accounts = (Invoke-RestMethod "$base/higgsfield/accounts" -Headers $headers).data
$accounts | Format-Table id, source, status, email_hint
```

下面的请求绑定你刚选定的 Firefox 账号，再写入一条本地草稿。用官方授权账号时同步调整 `execution` 和 `account_id`。

```powershell
$accountId = Read-Host '粘贴刚才列表中所选 Firefox 的 id'
$body = @{
    model = 'seedance_2_6'
    prompt = '雨后街道，水洼倒映霓虹灯。'
    execution = 'firefox'
    account_id = $accountId
    seconds = '4'
    size = '720x1280'
} | ConvertTo-Json -Compress
$job = Invoke-RestMethod "$base/videos" -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body))
$id = $job.id
```

需要引用已在工作台上传的图片时，可用下面的只读命令列出图片 ID。创建请求再追加 `"image_ids":["实际的图片ID"]`。不要把整个 `/api/state` 响应作为消息发送给外部服务。

```powershell
(Invoke-RestMethod 'http://127.0.0.1:18666/api/state').assets.image | Select-Object id, name
```

### 读取视频免费次数

```powershell
$quota = Invoke-RestMethod "$base/higgsfield/quotas" -Headers $headers
$quota | Select-Object total, count, covered, saved
$quota.models | Format-Table key, remaining, reported
```

汇总复用首页的计算逻辑。`count` 是去重账号数，`covered` 是至少有一个模型返回次数的账号数，`saved` 是使用导入预置或刷新异常时保存记录的账号数。`total` 合计视频任务模型的已知剩余次数，Seedance 标准版与 Flash 的共享次数只计一次。各模型的 `reported` 表示有几位账号提供了该数据。

**注意**　同邮箱以最近一次完整额度记录为准。`remaining: 0` 表示已用完，`remaining: null` 表示没有记录。若没有任何可计算的次数，`total` 也为 `null`。查询只读取本地记录，不触发官网额度刷新。请在[账号与额度](http://127.0.0.1:18666/#/accounts)更新过期记录。

## 06　任务查询与下载

### 直接创建视频任务

如果应用已有视频任务页面，可直接用 `POST /videos`，无需先调聊天接口。下面的示例复用第 04 节的 `client`。两个创建入口各执行一次会生成两条免费任务。

```python
job = client.videos.create(
    model="muse_video_2_0",
    prompt="清晨的湖面，镜头沿水面缓慢向前移动。",
    seconds="4",
    size="1280x720",
)
video_id = job.id
print(video_id, job.status, job.requires_action)
```

### 读取状态

`GET /videos/{video_id}` 使用聊天回执的 `video_id` 或视频对象的 `id`。本地任务 UUID 前加 `video_` 即可，不能传聊天 ID 或第三方任务 ID。以下是新建任务的示例响应。

```json
{
  "id": "video_f5a8bb34-674d-4e6e-b7dc-28bc93209493",
  "object": "video",
  "created_at": 1798000000,
  "model": "muse_video_2_0",
  "seconds": "4",
  "size": "1280x720",
  "status": "queued",
  "progress": 0,
  "completed_at": null,
  "expires_at": null,
  "remixed_from_video_id": null,
  "error": null,
  "requires_action": null,
  "content_available": false
}
```

| 返回状态 | 客户端应做什么 |
| --- | --- |
| `queued` 且 `requires_action=confirm_in_workbench` | 仅旧草稿可能出现；在工作台确认提交 |
| `queued` 且 `requires_action=confirm_on_website` | 在官网确认生成，完成后回工作台标记完成 |
| `queued` 且 `requires_action=check_history` | 先核对生成历史，避免重复提交 |
| `queued` 且无操作要求，或 `in_progress` | 已自动入队或正在处理，每隔 5–10 秒查询一次，设置总超时。状态查询不会重复提交 |
| `completed` | 检查 `content_available`。官网手动完成时可能需要在官网取回文件 |
| `failed` | 停止轮询，读取 `error.message`。平台返回的错误码在 `error.provider_code`，不要把生成失败当成未提交。 |

`progress` 仅在完成时为 100，其余为 0，不提供精确进度。`completed_at` 和 `expires_at` 没有可靠来源，返回 `null`。遇到人工确认状态时不要使用无限等待的 `create_and_poll`。

### 下载 MP4

`GET /videos/{video_id}/content` 成功返回 `video/mp4`，只支持 `variant=video`。`content_available=true` 表示工作台持有结果地址，文件可能仍需下载。用以下命令先查一次状态，再按需下载。`client.py` 遇到同名文件会停止，避免覆盖。

```powershell
.\.venv\Scripts\python.exe .\client.py --get $id
.\.venv\Scripts\python.exe .\client.py --download $id
```

## 07　错误与排查

HTTP 请求失败使用统一的 `error` 对象。任务本身失败时，状态查询仍会返回 HTTP 200 和 `status=failed`。

`GET /v1/videos/{video_id}` 的 `error.code` 保留 `task_failed`，`message` 返回经过脱敏的原因。`stage` 表示上传（`upload`）、提交（`submission`）或生成（`generation`）阶段。平台返回的状态、错误码分别在 `provider_status`、`provider_code`，没有时省略。`specific=false` 表示仅有通用提示，不能据此判断是审核、额度或服务器故障。没有可安全显示的信息时保留通用提示。

`GET /api/v1/videos/{task_id}` 保持 `error` 为字符串，另用 `error_detail` 提供上述对象。两条查询接口读取本机已保存的记录，不会重新生成。旧任务可在工作台点「查看原因 → 重新查询原因」读取原任务的最新信息。

```json
{
  "error": {
    "message": "时长超出该模型范围，单位为整秒。",
    "type": "invalid_request_error",
    "param": "seconds",
    "code": "invalid_parameter"
  }
}
```

| HTTP | code | 处理方式 |
| --- | --- | --- |
| 400 | `invalid_parameter` | 检查 `param` 指向的模型规格、消息、素材或账号选择 |
| 401 | `invalid_api_key` | 使用网页最近一次生成的本机密钥。客户端的 API Key 栏只填密钥值 |
| 403 | `forbidden` | 检查 Host 和 Origin，使用本机客户端 |
| 404 | `model_not_found` / `video_not_found` / `not_found` | 核对模型、任务 ID、方法和路径，特别是端口与重复的 `/v1` |
| 409 | `content_unavailable` | 尚无可下载地址。官网手动任务请前往官网 |
| 413 / 415 | `body_too_large` / `unsupported_media_type` | 核对请求大小、表单字段及文件类型 |
| 502 | `upstream_error` | 检查 18666 是否运行、工作台队列是否已有对应草稿、结果地址是否可用 |

**避免重复**　FRAME 的 `POST /api/v1/videos` 可携带 `Idempotency-Key`。原任务仍在时，重发相同键和相同任务参数会返回原任务，参数冲突返回 409。上传本身和 `/v1` 下的创建请求不去重。遇到超时、断开或 502，请先核对工作台。SSE 连接关闭不会删除已经创建的任务。

## 08　文件与验证

| 文件 | 用途 |
| --- | --- |
| [gateway.mjs](gateway.mjs) | 工作台自动启动本机兼容服务，默认只监听 `127.0.0.1:18667`。独立调试模式仍支持 `HF_LOCAL_API_KEY`，两种方式不可同时占用该端口 |
| [openapi.json](openapi.json) | OpenAPI 3.1 接口定义，可导入支持该格式的调试工具 |
| [frame.mjs](frame.mjs) · [插件验证记录](verification/frame-test.log) | 字字动画参考素材、草稿、状态与下载接口。与 gateway.mjs 一起使用 |
| [request.json](request.json) / [client.py](client.py) | HTTP 请求体和 Python 客户端 |
| [verify.py](verify.py) / [SDK 验证记录](verification/sdk-test.log) | 复制代码到临时目录，使用测试账号信息和模拟文件验证，无需登录 |
| [验证与恢复说明](verification/README.md) | 源文件校验、隔离测试及恢复方法 |

验证命令为 `.\.venv\Scripts\python.exe .\verify.py`。验证覆盖模型、聊天、SSE、视频创建与查询、文件传输和错误处理。未测试真实生成、付费扣款或实际视频质量。只在可信本机使用，原生 18666 和兼容示例均不要对外开放。

### 协议参考

模型列表与聊天回执的字段参考 [OpenAI Models](https://developers.openai.com/api/reference/resources/models/methods/list) 和 [Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)。视频对象参考已停用的 [Videos 创建接口](https://developers.openai.com/api/reference/resources/videos/methods/create)、[任务查询](https://developers.openai.com/api/reference/resources/videos/methods/retrieve) 和 [内容下载](https://developers.openai.com/api/reference/resources/videos/methods/download_content)。账号、免费次数、`video_id`、`requires_action` 和 `content_available` 属于本地扩展。
