# Higgsfield 18666 工作台

这是 18666 工作台的 Git 发布目录。代码、静态页面、测试和运行时依赖随仓库维护；**账号、Cookie、API 密钥、浏览器会话、任务、上传素材和视频不进入 Git**。

## 首次使用

1. 在 Windows 上安装 Node.js。当前版本已用 Node.js `26.13.1` 验证；所附 `playwright-core` 要求 Node.js `>=20`。
2. 克隆仓库，在仓库根目录运行 `.\启动_Higgsfield_Web_Node版.bat`，或运行 `node .\web_higgsfield\server.mjs`。
3. 打开 <http://127.0.0.1:18666/>。兼容 OpenAI 的接口默认为本机 `18667` 端口，需在工作台的“API 密钥”页面生成本机密钥。
4. 首次启动会创建空的 `web_higgsfield\data`。请在自己的电脑上自行导入或登录账号。

无需另行执行 `npm install`，运行所需的 `playwright-core` 与 Higgsfield CLI 已放在 `web_higgsfield\vendor`，保留了相应许可证和声明。本仓库**不包含**独立的 `Firefox-DE` 浏览器，也不包含 Node.js 二进制。网页登录和网页次数同步需要本机 Chrome 或 Edge；Firefox 专属功能需要客户自行配置对应环境。

## 网页一键更新

从这个版本起，工作台右上角有“检查更新”。点击后会从固定的公开 GitHub 仓库读取 `main` 分支的最新提交，确认后自动下载、运行测试、备份被替换的程序文件并重启本机服务。无需安装 Git，但需要能访问 GitHub，且 Windows PowerShell 和 Node.js 可用。**更新不会复制或覆盖** `web_higgsfield\data`、账号、Cookie、任务、上传素材、下载文件及本机 `node` 目录。任务正在提交时更新会被拒绝，稍后重试。

网页不会自动刷新，以免丢失尚未保存的提示词；服务重启完成后，用户可以手动刷新。如果新版本启动失败，更新助手会尝试恢复程序文件，备份记录保留在 `web_higgsfield\data\update-backups`。如果客户自行修改了程序源文件，这些文件会被官方版本替换，请先自行备份。

## 命令行更新已有客户

确认工作台没有运行中的任务后，停止本机服务，在**客户自己的克隆目录**执行：

```powershell
git pull --ff-only
.\启动_Higgsfield_Web_Node版.bat
```

`web_higgsfield\data` 等运行数据已被 `.gitignore` 排除，正常拉取不会覆盖这些文件。**不要**执行 `git clean -fdx`，不要把原有数据目录复制到仓库提交，也不要直接用一个全新的空克隆覆盖旧目录。如果客户曾修改代码文件，先备份修改并处理 Git 冲突，再更新。

Git 推送不会静默更新客户电脑。客户可使用网页按钮，或自行执行上述命令。不要在任务执行中强制重启服务。

## 验证与文档

账号与额度页的“刷新额度”会统计存活、确认封禁和待核对账号。只有平台明确返回 `HTTP 423 account_blocked` 或封禁提示的文件导入账号才会被“清除封禁账号”删除；Cookie 过期、401、Firefox 网页快照及暂时查询失败不会作为封禁删除。清除前会将完整账号列表备份在客户本机的 `web_higgsfield\data\ban-removal-backups`，该目录不会进入 Git。

```powershell
node --test .\web_higgsfield\test\*.test.mjs
```

OpenAI 兼容接口与调用示例见 [`OpenAI-API/API调用文档.md`](OpenAI-API/API调用文档.md)。
