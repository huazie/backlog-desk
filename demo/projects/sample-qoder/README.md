# sample-qoder 接口网关示例

demo 演示数据（qoder 适配器示例项目），全部内容均为虚构。

- 项目根：`demo/projects/sample-qoder/`（本 README）
- 记忆目录：模拟用户级 `~/.qoder/projects/-demo-projects-sample-qoder/memory/`
  （demo 构建下 `~` 映射到 `demo/` 目录，对应 `.qoder/projects/-demo-projects-sample-qoder/memory/`；
  项目 key 按真实编码规则：demo 即根目录，模拟项目路径 `/demo/projects/sample-qoder`，
  根路径 `/` 与路径分隔符统一替换为连字符 → `-demo-projects-sample-qoder`）
- 演示要点：qoder 的 memoryRoot 直指用户级项目 key 目录下的 memory 子目录、contextFiles/syncFile 为 MEMORY.md、不支持自动派发（dispatchCommand 留空）
