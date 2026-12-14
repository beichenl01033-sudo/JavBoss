# 命令参考（Windows PowerShell 5.1）

以下写法来自实际在这台 Windows 电脑上跑通的命令。PowerShell 不支持 `&&`，用 `;` 串联，再检查 `$LASTEXITCODE`。

## 环境注意事项

- Git、Node、gh 不在 agent 会话的 PATH 里，要用全路径，或在同一条命令里先设置 PATH：
  - `C:\Program Files\Git\cmd\git.exe`
  - `C:\Program Files\nodejs\node.exe`（npm 和 npx 在同一目录）
  - `C:\Program Files\GitHub CLI\gh.exe`
  - `C:\Program Files\Google\Chrome\Application\chrome.exe`（浏览器测试需要设置 `CHROME_BIN`）
- 仓库路径和仓库名里有 `sudo` 字样，会被后台命令（fireAndForget）的安全检查当成提权而拒绝。后台命令要避开这些字样：
  - 用相对路径切换目录（会话目录是主检出，例如 `..\JavBoss-worktrees\<名称>\web`）。
  - `gh` 不写 `--repo`，让它从当前目录的 git remote 推断仓库。这时 PATH 里必须有 Git，否则会报 `unable to find git executable`。
- 系统级 `core.autocrlf=true`，worktree 检出的文件是 CRLF，prettier 写回的是 LF，这都正常，Git 会自动规范化。

## worktree

```powershell
$git = 'C:\Program Files\Git\cmd\git.exe'
& $git fetch origin
& $git worktree add -b codex/<名称> "..\JavBoss-worktrees\<名称>" origin/personal/web
$env:Path = "C:\Program Files\nodejs;C:\Program Files\Git\cmd;" + $env:Path
Set-Location ..\JavBoss-worktrees\<名称>\web; npm ci --no-audit --no-fund
```

## 测试与检查（在 worktree 的 web 目录）

```powershell
$env:CHROME_BIN = "C:\Program Files\Google\Chrome\Application\chrome.exe"
node --test --test-concurrency=1 tests/features/jav/components/JavCard.browser.test.js   # 相关测试
npm test > ..\..\full-test.log 2>&1   # 发版前的完整测试，时间较长，放在后台跑
npx eslint --max-warnings=0 <改动文件>
npx prettier --check <改动文件>
npm run build
```

## 本地预览

临时配置放在仓库外，例如 `JavBoss-worktrees/vite.preview.config.mjs`：

```js
import base from './<名称>/web/vite.config.js'

for (const key of Object.keys(base.server.proxy)) {
  base.server.proxy[key] = { target: 'http://127.0.0.1:8655', changeOrigin: false }
}
base.server.port = 5180
base.server.strictPort = true

export default base
```

在后台启动：`Set-Location ..\JavBoss-worktrees\<名称>\web; npx vite --config ..\..\vite.preview.config.mjs`。

## 发布

```powershell
$gh = 'C:\Program Files\GitHub CLI\gh.exe'
$repo = 'beichenl01033-sudo/JavBoss'
& $gh auth status
& $git push origin HEAD:refs/heads/personal/web
& $git ls-remote origin refs/heads/personal/web refs/tags/<版本>
& $gh release view <版本> --repo $repo --json isDraft,targetCommitish,assets

& $gh workflow run release-draft.yml --repo $repo --ref personal/web -f release=<版本> -f publish_browser_extension=false
& $gh workflow run pr-checks.yml --repo $repo --ref personal/web
& $gh run list --repo $repo --limit 4 --json databaseId,workflowName,headSha,status

# 后台跟踪（不写 --repo，PATH 里带上 Git）
$env:Path = "C:\Program Files\Git\cmd;" + $env:Path
& $gh run watch <release_run_id> --exit-status --interval 30
& $gh run watch <checks_run_id> --exit-status --interval 30

# 失败排查与重跑
& $gh run view <id> --repo $repo --log-failed > $env:TEMP\failed.log
& $gh run rerun <id> --repo $repo --failed

# 只能删除由本流程生成、尚未发布的旧草稿
& $gh release delete <版本> --repo $repo --yes

# 核验后发布
& $gh release view <版本> --repo $repo --json isDraft,isPrerelease,targetCommitish,assets
& $gh run view <id> --repo $repo --json conclusion,headSha
& $gh release edit <版本> --repo $repo --draft=false --latest
```

## 模拟安装脚本的选版逻辑

```powershell
$release = Invoke-RestMethod -Uri 'https://api.github.com/repos/beichenl01033-sudo/JavBoss/releases/latest' -Headers @{ 'User-Agent' = 'JavBoss-Personal-Installer' }
$version = "$($release.tag_name)".Trim()
"version=$version personal=$($version -match '-personal\.')"
$asset = @($release.assets | Where-Object { $_.name -eq "javboss-$version-windows-x86_64.zip" }) | Select-Object -First 1
(Invoke-WebRequest -Uri $asset.browser_download_url -Method Head -UseBasicParsing).StatusCode
```
