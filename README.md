# Higgsfield 18666 工作台

这是 18666 工作台的 Git 发布目录。代码、静态页面、测试和运行时依赖随仓库维护；**账号、Cookie、API 密钥、浏览器会话、任务、上传素材和视频不进入 Git**。

## 首次使用

1. 在 Windows 上安装 Node.js。当前版本已用 Node.js `26.13.1` 验证；所附 `playwright-core` 要求 Node.js `>=20`。
2. 克隆仓库，在仓库根目录运行 `.\启动_Higgsfield_Web_Node版.bat`，或运行 `node .\web_higgsfield\server.mjs`。
3. 打开 <http://127.0.0.1:18666/>。兼容 OpenAI 的接口默认为本机 `18667` 端口，需在工作台的“API 密钥”页面生成本机密钥。
4. 首次启动会创建空的 `web_higgsfield\data`。请在自己的电脑上自行导入或登录账号。

无需另行执行 `npm install`，运行所需的 `playwright-core` 与 Higgsfield CLI 已放在 `web_higgsfield\vendor`，保留了相应许可证和声明。本仓库**不包含**独立的 `Firefox-DE` 浏览器，也不包含 Node.js 二进制。网页登录和网页次数同步需要本机 Chrome 或 Edge；Firefox 专属功能需要客户自行配置对应环境。

## 更新已有客户

确认工作台没有运行中的任务后，停止本机服务，在**客户自己的克隆目录**执行：

```powershell
git pull --ff-only
.\启动_Higgsfield_Web_Node版.bat
```

`web_higgsfield\data` 等运行数据已被 `.gitignore` 排除，正常拉取不会覆盖这些文件。**不要**执行 `git clean -fdx`，不要把原有数据目录复制到仓库提交，也不要直接用一个全新的空克隆覆盖旧目录。如果客户曾修改代码文件，先备份修改并处理 Git 冲突，再更新。

Git 推送不会自动更新客户电脑。客户需要自行拉取，或者后续单独部署自动更新流程。不要在任务执行中强制重启服务。

## 验证与文档

```powershell
node --test .\web_higgsfield\test\*.test.mjs
```

OpenAI 兼容接口与调用示例见 [`OpenAI-API/API调用文档.md`](OpenAI-API/API调用文档.md)。
