# Backlog Desk

[![NPM Publish](https://github.com/huazie/backlog-desk/actions/workflows/publish.yml/badge.svg)](https://github.com/huazie/backlog-desk/actions/workflows/publish.yml) [![npm version](https://img.shields.io/npm/v/backlog-desk.svg?style=flat&logo=npm)](https://www.npmjs.com/package/backlog-desk) [![Node version](https://img.shields.io/badge/node-%3E%3D18-green?style=flat&logo=node.js)](https://nodejs.org/) [![license](https://img.shields.io/badge/license-MIT-orange)](https://github.com/huazie/backlog-desk/blob/main/LICENSE) [![GitHub Repo stars](https://img.shields.io/github/stars/huazie/backlog-desk?style=flat)](https://github.com/huazie/backlog-desk/stargazers)

> 本地零依赖工作台，读取各项目 Agent 记忆目录下的改造清单，双向自动跟踪改造推进。

[英文说明/English Documentation](README_EN.md)

## 快速开始

```bash
# 方式一：npx 直接运行（无需安装）
npx backlog-desk

# 方式二：全局安装后使用 bdesk 命令（无参即可启动）
npm i -g backlog-desk
bdesk                 # 等价于 bdesk start

# 方式三：不安装，直接在 backlog-desk 项目目录启动
cd backlog-desk
npm start                # 开发模式：数据目录 = 仓库根，配置读 config/workbench.json
node bin/cli.js start    # 直接运行项目内 CLI：数据目录 = ~/.backlog-desk，等价于 bdesk start
```

浏览器打开 `http://127.0.0.1:8787`。默认只监听 `127.0.0.1`，不对外暴露；关闭终端即停止。

首次使用建议先生成用户态配置（默认落 `~/.backlog-desk/`）；不生成也能启动，只是项目列表为空：

```bash
bdesk init                         # 生成空配置模板，之后在页面「项目配置」中登记项目
bdesk init --from ./我的配置.json   # 从既有配置导入
bdesk doctor                       # 体检：项目路径、清单文件、配置端口占用
bdesk stop                         # 按数据目录的 PID 文件优雅停止看板（也可加 --port 按监听端口定位）
bdesk demo                         # 示例复制到临时目录启动（8788），包内 demo/ 只读
bdesk skill                        # 按 agent（默认 workbuddy）安装协作约定 skill 到当前项目，Agent 会话自动加载
bdesk skill --all                  # 一次安装到全部已接入 Agent 的项目级技能目录
```

## 命令

| 命令 | 作用 |
|---|---|
| `bdesk [start]` | 启动看板（默认命令；`127.0.0.1:8787`，`Ctrl+C` 停止）；启动后在数据目录写入 `bdesk.pid` |
| `bdesk stop` | 停止看板：优先按数据目录的 `bdesk.pid` 定位进程优雅停止（`--port N` 可按监听端口定位；Windows `taskkill /T`，POSIX `SIGTERM` 超时补 `SIGKILL`）；未运行直接提示 |
| `bdesk init` | 生成用户态配置，已存在则不覆盖 |
| `bdesk doctor` | 体检：项目路径、清单文件、配置端口占用 |
| `bdesk demo` | 脱敏示例复制到临时目录启动（8788，包目录只读，不碰真实记忆） |
| `bdesk skill` | 按 agent 安装「改造清单协作约定」skill：默认 `--agent workbuddy`，装当前项目 `.workbuddy/skills/bdesk-collab/`；`--all` 一次批量安装/卸载全部已声明 `skillDir` 的适配器（与 `--agent` 互斥；`--dir` 在 `--all` 下作为父目录，逐 agent 落 `<DIR>/<skillDir>/skills/bdesk-collab/`）；`--global` 装用户级 `~/.workbuddy/skills/`；`--force` 覆盖（即更新到当前模板版本）；`--uninstall` 卸载（按 `--agent` / `--all` / `--global` / `--dir` 定位，只删 `bdesk-collab` 目录，不碰其他技能）。模板分层：通用版 `skill/SKILL.md` 用 `{{AGENT}}` / `{{SKILLS_DIR}}` / `{{HOME_SKILLS_DIR}}` / `{{MEMORY_DIR}}` 占位符，安装时按 agent 注入实际路径；`skill/<agent>/SKILL.md` 为可选定制覆盖 |
| `bdesk help` | 显示完整帮助（等价 `-h` / `--help`） |
| `bdesk --version` | 显示版本号（等价 `-v`） |

> 新增 agent 支持：适配器由配置驱动（单一权威源）——在「Agent 配置」抽屉或 `config` 的 `agents` 里新增适配器并声明 `skillDir`（技能根目录名，如 `.claude`），即可 `bdesk skill --agent <名字>`（模板路径与记忆说明由 `skillDir` / `memoryHint` / `memoryDir` 占位符自动注入，通用正文零改动；某 agent 需要定制正文时，新建 `skill/<agent>/SKILL.md` 整份覆盖）。用户态配置的同名适配器逐字段覆盖内置定义。
>
> **启动自动同步**：历史用户的 `config.json` 是安装 / `bdesk init` 时的内置快照——升级后内置新增的适配器不会自动出现。服务启动时按内置 `default.json` **只增不改**补齐缺失的适配器（已有条目可能是你改过的，一律不动；内置已移除的也不删除），控制台会打印补齐名单。

### 内置适配器

| Agent | 项目级技能目录 | 默认记忆目录 | 派发命令（headless） |
|---|---|---|---|
| workbuddy | `.workbuddy/skills/` | `.workbuddy/memory/` | 无公开 headless CLI，留空 |
| trae | `.trae-cn/skills/`（国内版实测） | 用户级 `.trae-cn/memory/projects/<项目key>/`（项目 key 由 Trae 按项目路径生成；跨项目偏好在其同级 `user_profile.md`） | 无公开 headless CLI，留空 |
| qoder | `.qoder/skills/`（插件技能由 IDE 版本化管理，`.qoder/skills/` 仅承载协作约定 skill） | 用户级 `~/.qoder/projects/<项目key>/memory/`（项目 key 由项目路径编码生成：盘符冒号与路径分隔符替换为连字符，无哈希后缀；跨项目记忆在其上级 `~/.qoder/memory/`） | 无公开 headless CLI，留空 |
| codearts | `.codeartsdoer/skills/`（个人级技能在 `~/.codeartsdoer/skills`） | 用户级 `~/.codeartsdoer/memory/<项目key>/`（项目 key 由项目路径编码生成：盘符冒号与路径分隔符替换为连字符，实测 `E:\fleaworkspace\flea-framework` → `E--fleaworkspace-flea-framework`；个人级记忆在 `~/.codeartsdoer/codearts-data/opencode.db` SQLite 库，不参与工作台） | 无公开 headless CLI，留空 |
| dsh | `.dsh/skills/` | **留空 = 记忆目录即项目记忆根** | 无文档化 stdin，留空 |
| claude | `.claude/skills/` | 用户级 `~/.claude/projects/<项目key>/memory/`（自动记忆，项目 key 由 git 仓库路径编码生成） | `claude -p < {{PROMPT_FILE}}` |
| codex | `.codex/skills/` | 用户级 `~/.codex/memories/`（Codex Memories 生成层） | `codex exec --sandbox workspace-write - < {{PROMPT_FILE}}`（Windows 支持实验性） |

> claude / codex 派发默认绕过交互授权（改动自动生效），请仅在可信项目开启 `autoDispatch`；codex 需 workspace-write 沙箱写文件。
> **dsh 记忆路径随记忆插件**，无固定值——建项目时把「记忆根 memoryRoot」指到所用插件的实际记忆目录（含项目外路径均可）：dsh-memory-palace 为项目内 `.deepseek-harness/`、dsh-persist 为 `~/.dsh-memory/projects/<key>/`、dsh-workspace-memories 默认 `~/.dsh/workspace-memory/<工作区>/`（可配置为项目内 `.dsh/memory/`）。`syncFile` 需与插件记忆文件名一致（如 dsh-persist 为 `memory.md`）。
> 已安装的旧版 skill 副本升级模板后需 `bdesk skill --force`（用户级加 `--global`）刷新。

## 常用选项

| 选项 | 说明 |
|---|---|
| `--port N` | `start` / `demo` 的端口（默认 8787 / demo 8788；优先级 `--port` > `PORT` > 配置 `port`）；`stop` 指定时按该监听端口定位进程 |
| `--host H` | `start` 的绑定地址（默认 `127.0.0.1`；端口来自 `PORT` 且未传 `--host` 时默认 `0.0.0.0`） |
| `--config FILE` | 指定配置文件（`start` / `stop` / `doctor`） |
| `--data-dir DIR` | 指定数据目录（`start` / `stop` / `init` / `doctor`；默认 `~/.backlog-desk/`，也可用 `BACKLOG_HOME` 环境变量） |
| `--from FILE` | `init`：从既有配置导入（相对项目路径会按当前目录展开成绝对路径） |
| `--force` | `init`：覆盖已存在的配置 |
| `--help` / `-h` | 显示完整帮助 |
| `--version` / `-v` | 显示版本号 |

环境变量：`PORT` 指定 `start` 端口（仅当端口确实取自 `PORT`、且未传 `--host` 时默认绑定 `0.0.0.0`；显式 `--port` 仍只监听回环）、`BACKLOG_HOME` 指定数据目录；优先级与默认值见上表。

> 省略 `start` 也可以：`bdesk`（无参）与 `bdesk --port 9000`（仅带选项）都等价于 `bdesk start`，但 `--help` / `-h` / `--version` / `-v` 除外。未知命令也打印帮助，但退出码为 1。

命令行内随时查看完整说明：`bdesk help`。

## 数据与隐私

- **唯一权威源永远是各项目自己的记忆文件**（`改造清单.md` 标记区块），不复制、不集中存储。
- 全局安装的 `bdesk` 不写包目录：运行态产物（配置副本、`history.jsonl`、写前备份、启动时写入并在退出时清理的 `bdesk.pid`）统一落 `~/.backlog-desk/`；`npm start` 开发模式改落仓库根；`bdesk demo` 把示例复制进系统临时目录后再校准，同样不写包目录。
- 包内 `demo/` 为脱敏虚构示例，仅供演示；npm 发布包不含任何真实项目记忆。

## 清单文件格式

工作台只读写各项目记忆目录下 `改造清单.md` 的标记区块，区块外内容原样保留：

```markdown
<!-- backlog:begin -->
| id | priority | status | title | note | updated |
| --- | --- | --- | --- | --- | --- |
| 1 | P1 | todo | 示例条目 | 说明 | 2026-11-09 |
<!-- backlog:end -->
```

`priority` = `P0`~`P3`；`status` = `todo` / `doing` / `done` / `removed`；`updated` 为 `YYYY-MM-DD`。页面改动即时写回该文件，并在 `MEMORY.md` 维护状态镜像、当日日志追加决策留痕。

## 任务卡派发

任务卡（改造项新增或状态转「进行中」时生成）除了手动「复制指令」粘贴到 Agent 会话，还支持配置命令模板后由工作台直接派发给对应 Agent 执行：

**1. 适配器配置派发命令**：「Agent 配置」→ 对应适配器卡片的 `dispatchCommand` 字段，填命令模板。占位符在执行时替换：

| 占位符 | 说明 |
|---|---|
| `{{PROMPT_FILE}}` | **必含**。任务卡 prompt 临时文件的完整路径，指令内容全在里面 |
| `{{PROJECT_ROOT}}` | 可选。项目代码根目录 |
| `{{MEMORY_DIR}}` | 可选。项目记忆目录 |

命令须用 Agent 的 headless（非交互）模式执行，从文件读取指令（重定向最稳），例如：

```bash
claude -p < {{PROMPT_FILE}}
```

留空 = 该适配器不支持派发（如 workbuddy 无 headless CLI），任务卡仅生成待手动复制；非空时保存校验必须包含 `{{PROMPT_FILE}}`。

**2. 项目开启自动派发**：项目卡勾选「自动派发 autoDispatch」。**默认关闭**——自动派发等于授权 Agent 无人值守改代码，必须显式 opt-in；适配器未配置派发命令时无法开启。

**3. 运行时行为**（无需配置，均为默认）：

- 派发进程在项目根目录执行，每项目同时最多 1 个，后续任务卡排队；
- 超时 30 分钟强杀进程树；
- prompt 与 stdout/stderr 落数据目录 `dispatch-logs/`，任务卡「派发日志」可直接查看；
- 退出码 0 → 任务卡置「已派发」；失败或超时 → 回退待派发并显示原因，可重试；
- Agent 把清单条目改为 `done` 后，对应任务卡自动关闭。

## 清单自稽核

看板周期比对清单 note 里的提交留痕与 git 仓库实际状态（服务端 `/api/verify-commits`；git 调用走隔离专职 worker，连续失败自杀、由服务端检测重生自愈），行内出徽标与警示图标，共六类结论：

| 结论 | 触发 | 处理 |
|---|---|---|
| 虚报 | note 表述「已推送 / 已在远端 / 已 push」而实测未推送 | 仅警示；编辑保存时 confirm 拦截 |
| 留痕失实 | 留痕 hash 在仓库中不存在 | 徽标转警示色（抄错或失实） |
| 滞后 | 远端 commit message 已有（#N）引用、或行 hash 实测已推送，但行状态 / note 未跟上 | **唯一自动修类**：按 git 事实自动把表述回填为「已推送」，写专属日志留痕 |
| 状态回退 | 已推送行被改回待办 / 进行中 | 仅警示（不自动恢复 done，防误杀故意重开） |
| 跨仓留痕 | 改造发生在其他仓：hash 依次到其余项目代码根、父仓链、同级仓探测 | 中性提示「是其他仓库的提交，留痕真实」 |
| 词间矛盾 | 同一 80 字窗口互斥状态词并存（如「已推送 待推送」） | 独立警示；事实已推送时自动删陈旧态词并修补标点 |

自动修只走「事实单向确定」的安全子集：滞后按 git 事实回填、矛盾删陈旧态词（绝不删「已推送」做降级，虚报类一律人判）；表述词表（claim 与否定变体：未 / 待 / 还没 / 尚未 / 没有 push 等）为统一字典，扩词只改一处。

**手动稽核**：项目行 ⟳ 按钮清掉该项目前端结论与服务端判定 / 远端全集 / 跨仓三类缓存后即时重测，完成 toast 摘要「N 处警示（分项计数）」或「全部一致」——另一端 push、远端重写、note 改动等运行中差异无需等缓存过期。

**开关与周期**（「跟踪」抽屉；项目级同名配置字段覆盖全局）：

- `autoAudit` 自动稽核：默认开；关闭后仅剩手动 ⟳，连带停滞后回填；
- `auditIntervalSec` 稽核周期：30~600 秒，默认 60（下限对齐服务端 30 秒判定缓存，更小只会重复拿缓存）。

demo 演示态与 file:// 静态产物自动关闭稽核。

## 跨平台

支持 Windows / Linux / macOS，Node ≥ 18；CI 用 3 个系统 × 4 个 Node 版本（18 / 20 / 22 / 24）跑同一套 198 项回归。

- 路径统一走 `path.join` / `path.resolve`；`~/` 展开按当前平台判断分隔符，配置里的绝对路径按 POSIX 与 Windows 两种写法一并校验。
- 写回记忆文件时**沿用原文件的 CRLF / LF 风格**，不会把 Windows 的 CRLF 清单改成混合换行；区块外内容逐字节保留。
- 文件监听逐目录注册、不用 `recursive`，避免 Linux 抛 `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM`；临时目录删除带重试，兼容 Windows 文件句柄。
- 仓库文本由 `.gitattributes` 统一为 LF，避免 shebang 被写成 CRLF；`bdesk demo` 的示例复制到系统临时目录后再校准，包内 `demo/` 只读。

## 本机开发

```bash
cd 本仓库根目录
npm start            # 开发模式：数据目录 = 仓库根，配置读 config/workbench.json
BACKLOG_HOME=. npm start   # 等价，显式指定数据目录
```

`config/workbench.json` 是本机私有配置（已忽略、不进 npm 包），项目路径写相对仓库根的 `../项目名` 即可，服务端会按包目录解析，不依赖启动时的工作目录；换机器只需保持兄弟目录结构，无需改盘符。`bdesk init --from` 导入时会把相对路径展开成绝对路径，用户态配置不依赖启动 `bdesk` 时的目录。

验证（推荐，一条命令，无需预先起服务）：

```bash
npm test
```

`npm test` 会在系统临时目录造两个脱敏 fixture 项目、自启隔离服务、依次跑四套回归（40 + 40 + 37 + 81 项，末套为稽核回归），结束后关闭服务并删除临时目录，不读写任何真实项目记忆。

本机真实项目验收（需先 `npm start`，会临时改动 `config/workbench.json` 登记的项目清单并按快照还原）：

```bash
npm run test:local         # 等价于依次跑 tests/smoke.js、sync-check.js、track-check.js、audit-check.js
```

四套脚本跑完都会自动还原配置、`history.jsonl` 与临时目录，不留验收痕迹。

## 功能

| 功能 | 操作 |
|---|---|
| 切换项目 | 左侧项目栏单击；双击项目卡片进入编辑 |
| 项目配置 | 顶部「项目配置」按钮，填 `projectRoot` / `memoryRoot` / Agent 适配器（支持 `~/` 路径） |
| 配置其他 Agent | 顶部「Agent 配置」→ 抽屉右上角「新增适配器」；每个适配器卡片独立编辑，头部「保存」仅提交该卡片且抽屉保持打开，点卡片头部可收起/展开；删除卡片「×」二次确认（被项目占用或仅剩一个时不可删，未保存的新增卡直接移除）→ 填 `memoryDir` / `backlogFile` / `contextFiles` / `syncFile` / `dailyFile` / `skillDir`（技能根目录名，配置后可 `bdesk skill --agent <名字>` 安装，留空不支持）/ `dispatchCommand`，再到项目里选它 |
| 新增改造项 | 表格上方填标题、优先级、说明 →「添加」 |
| 改优先级 / 状态 / 文案 | 表格内下拉或输入框，失焦即保存并写回 |
| 删除改造项 | 「移除」= 标记 `removed` 保留决策记录；「×」= 彻底删除（二次确认，有写前备份） |
| 筛选 | 搜索框 + 优先级 + 状态下拉 |
| 记忆速览 | 右侧展示 `MEMORY.md` 全文、近期日志标题与末尾内容；「同步」按钮按当前清单校准一次 |
| 自动感知 | 记忆目录文件变化自动刷新看板（SSE 主通道 + 10 秒轮询兜底）；正在表格输入时不会打断 |
| 漂移提示 | 表格上方提示条显示「清单与镜像一致 / 待校准 / 无基线」，可一键校准 |
| 待派发任务卡 | 新增或状态转「进行中」时生成；点「复制指令」粘贴到 Agent 会话，「完成」关闭任务卡；配置了派发命令的适配器可自动执行（见下方「任务卡派发」），任务卡带派发状态徽标与「立即派发」「派发日志」操作 |
| 稽核徽标 | done / todo / doing 行按 note 留痕与 git 事实周期比对，出虚报 / 失实 / 滞后 / 回退 / 跨仓 / 词间矛盾六类结论徽标，滞后与矛盾按安全子集自动修（见「清单自稽核」） |
| 手动稽核 | 项目行 ⟳ 按钮：清前端结论与服务端三类缓存即时重测，toast 摘要警示分项 |
| 跟踪设置 | 顶部「跟踪」→ 四个开关（自动感知 / 自动校准 / 自动稽核 / 生成任务卡）+ 稽核周期输入（30~600 秒）+ 当前监听目录数与告警；项目级同名配置字段可覆盖全局开关 |
