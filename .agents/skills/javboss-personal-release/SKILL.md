---
name: javboss-personal-release
description: "为 beichenl01033-sudo/JavBoss 个人版开发新功能并发布 vX.Y.Z-personal.N：从 personal/web 开 worktree、本地验证与预览、推送、构建、PR checks、发布为 Latest，并验证 install-personal.ps1 能取到新版。上游 Solr159/JavBoss 的草稿发布用 javboss-release，不用本 skill。"
---

# JavBoss 个人版开发与发布

用户通过下面的命令更新，它只读取仓库的 **Latest Release**。不要改这条命令或安装脚本的选版逻辑：

```powershell
irm https://raw.githubusercontent.com/beichenl01033-sudo/JavBoss/personal/web/scripts/install-personal.ps1 | iex
```

`install-personal.ps1` 要求 Latest 的 `tag_name` 含 `-personal.`，且带有资产 `javboss-<tag>-windows-x86_64.zip`。草稿、prerelease 或缺 Windows 包，用户都拿不到更新。

具体命令（全路径、PowerShell 写法、gh 用法）见 [命令参考](references/commands.md)。

## 基本事实

- 仓库 `beichenl01033-sudo/JavBoss`。个人功能（LTX、高光、个人播放等）只在 **personal/web**；**main** 跟随上游，不要基于 main 开发或构建个人版。
- 版本号：`<上游版本>-personal.<N>`。同一上游版本内 N 递增；合入新的上游版本后从 1 开始（例如 `v2.1.8-personal.3` 之后合入上游 v2.2.0，得到 `v2.2.0-personal.1`）。用户未指定时按此规则提议并确认。
- 构建产物只有 `windows-x86_64` 和 `macos-arm64` 两个主程序包；浏览器扩展包可选。
- 仓库自带的 `release-publish.yml` 只接受 `vX.Y.Z` 和扩展标签，会拒绝 personal 标签；个人版用 `gh release edit` 发布，不要运行它。
- 用户本机通常装有正式版 JavBoss（`%LOCALAPPDATA%\JavBoss`，默认端口 8655，见同目录 `config.toml` 和 `.version`）。

## 一、开发

1. **隔离工作区。** 其他任务可能同时改主检出，不要在主检出上切分支、改文件或清理。`git fetch origin` 后，从 **origin/personal/web** 建 worktree，放在仓库同级的 `JavBoss-worktrees/<名称>`，分支用 `codex/<名称>`。worktree 里 `web/` 需要单独 `npm ci`。
2. **遵守仓库 `AGENTS.md`。** 包括前端目录归属、不改 README、数据库迁移规则、测试放在 `web/tests/` 并镜像源码路径。
3. **隐藏而非删除。** 用户说"去掉但保留能力"时，用默认关闭的 props 或开关隐藏 UI，处理函数保持接线，并让依赖它的测试页面显式打开（例如 `JavCard` 的 `showExternalLinks`）。
4. **涉及改动用户文件的操作**（如 LTX 标记会真实重命名视频及同名字幕、NFO、海报），先读后端实现，给用户说明影响；回答文件时间等问题时以源码和实测为据。
5. **开发中的验证**：跑改动相关的单元和浏览器测试，并对改动文件执行 eslint 与 prettier --check。UI 改动要在浏览器里实际看效果（截图或预览）。

## 二、本地预览（用户想体验时）

在 worktree 的 `web/` 下用仓库外的临时 Vite 配置启动开发服务器（端口如 5180），把全部代理指向本机已安装的后端（8655）。它使用用户真实的媒体库，必须提醒：会改文件的操作是真实操作。预览服务器随会话结束停止。

## 三、发布前检查（发版前必须完成）

1. **本地跑完整前端测试**（`npm test`，设置 `CHROME_BIN`），不能只跑相关测试。历史教训：只跑卡片测试，漏掉了依赖卡片链接的外部链接设置测试，导致第一次 PR checks 失败。
2. 本机已知的环境性失败，可在核对后忽略，以 CI 为准：
   - `BrowserScrapePanel` 相关：本机缺 `openssl`（`spawnSync openssl ENOENT`）及其后续超时。
   - `javdbAssist` 打不开扩展弹窗：`net::ERR_BLOCKED_BY_CLIENT`。
   - `previewDisplay` 的可见性断言。
   其他失败一律当作真实问题处理。
3. 后端有改动时，用仓库内 `GOCACHE` 跑相关 Go 测试。
4. 整仓 `npm run lint` 在这台 Windows 上会因 CRLF 检出报数万条错误；只对改动文件跑 eslint 和 prettier。
5. 提交前审阅 `git diff --cached`，只暂存本次文件。提交信息沿用 `type(scope): 摘要`，并加 `Co-authored-by: factory-droid[bot] <138933559+factory-droid[bot]@users.noreply.github.com>`。

## 四、发布

用户明确要求"发布新版本"即授权推送 personal/web、运行构建并发布 Latest。

1. **身份与权限。** 确认 `git config user.name/user.email` 已配置、`gh auth status` 已登录且有 `repo` 与 `workflow` 权限。缺失时停下，请用户自己配置（`git config --global ...`、`gh auth login`）；绝不替用户设置或覆盖 Git 身份。
2. **推送。** 再次 fetch，确认 personal/web 没有别人的新提交。有则先 rebase 或合并，重新跑检查。然后推送 `HEAD:refs/heads/personal/web`，记录完整 SHA。
3. **确认版本未被占用。** 查同名 Release 和标签。已发布则停止；有同名标签但没有 Release，报告冲突，不移动、不删除标签。
4. **触发两个工作流**，都用 `--ref personal/web`：
   - `release-draft.yml`：传 `release=<版本>`；`publish_browser_extension` 只有在 `browser-extension/manifest.json` 版本比最近一个带扩展包的 Release 新时才设为 `true`，否则 `false`。
   - `pr-checks.yml`：与以往发版一致，作为发布门槛。
   记录两个运行 ID，并核对它们的 `headSha` 等于刚推送的 SHA。
5. **等待。** 用后台 `gh run watch --exit-status` 跟踪，不要阻塞轮询。构建和检查一般要十几到二十分钟。
6. **失败处理。**
   - 先看 `gh run view <id> --log-failed`，判断是否由本次改动引起。若是，修复，本地复验，推新提交，再重新构建。
   - 已知偶发：Windows background tools 里的 `TestAdaptiveSeekWithRealMPVKeyEvents`（解码器状态还是"初始化中"）。改动与 MPV 无关时，用 `gh run rerun <id> --failed` 重跑确认，不要为它改代码。
   - 需要重新构建时，先删除旧的同版本草稿，免得同一版本留下一个指向旧 SHA 的草稿。只有满足两个条件才能删：它仍是**草稿**，并且是本流程针对旧 SHA 生成的。草稿还没有标签；`release-draft` 的 publish 步骤遇到已存在的同名标签会直接失败。不要删除已发布的 Release 或任何标签。
7. **发布前核验**，全部满足才可发布：草稿 `isDraft=true`、`isPrerelease=false`、`targetCommitish` 等于推送的 SHA；两个平台包都在且大小非零；`release-draft` 与 `pr-checks` 在同一 SHA 上都是 `success`。
8. **发布为 Latest：** `gh release edit <版本> --draft=false --latest`。正文沿用 workflow 生成的自动说明，以往个人版都是这样；用户要中文更新日志时再另写。
9. **验证安装脚本能取到新版。** 按 `install-personal.ps1` 的逻辑匿名请求 `releases/latest`，确认 `tag_name` 是新版本且匹配 `-personal.`，Windows 资产存在且下载地址返回 200。不要替用户在本机实际运行安装。

## 汇报

先说结果：已发布的版本链接，或卡在哪一步。再列出：

- 提交 SHA 和两个运行链接。
- 本地与 CI 检查结果，包括哪些本地失败属于环境问题、依据是什么。
- 中途删除或重建过的草稿。
- 需要用户处理的事项，例如身份邮箱看起来不对、预览服务器仍在运行。
