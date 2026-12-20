# sample-codearts 数据管道示例

demo 演示数据（codearts 适配器示例项目），全部内容均为虚构。

- 项目根：`demo/projects/sample-codearts/`（本 README）
- 记忆目录：模拟用户级 `~/.codeartsdoer/memory/-demo-projects-sample-codearts/`
  （demo 构建下 `~` 映射到 `demo/` 目录，对应 `.codeartsdoer/memory/-demo-projects-sample-codearts/`；
  项目 key 按真实编码规则：demo 即根目录，模拟项目路径 `/demo/projects/sample-codearts`，
  根路径 `/` 与路径分隔符统一替换为连字符 → `-demo-projects-sample-codearts`，
  目录内直接是 `MEMORY.md`）
- 演示要点：codearts 的 memoryRoot 直指用户级项目 key 目录（内即 MEMORY.md）、个人级记忆在
  `~/.codeartsdoer/codearts-data/opencode.db`（SQLite 库，不参与工作台）、不支持自动派发（dispatchCommand 留空）
