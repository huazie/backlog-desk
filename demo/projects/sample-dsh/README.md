# sample-dsh 实验追踪示例

demo 演示数据（dsh / DeepSeek Harness 适配器示例项目），全部内容均为虚构。

- 项目根：`demo/projects/sample-dsh/`（本 README）
- 项目记忆目录：`demo/.dsh/sessions/--demo-projects-sample-dsh--/`
  （`~/.dsh/sessions/--demo-projects-sample-dsh--`；dsh 的项目记忆目录位于用户级 `.dsh/sessions/` 下，
  项目 key 按项目路径编码并以 `--` 前后包裹，如 `E:\fleaworkspace\backlog-desk` → `--E-fleaworkspace-backlog-desk--`；
  dsh 的 memoryDir 为空串，memoryRoot 直接指向该目录，改造清单与长期记忆均在此目录）
- 演示要点：按 dsh 现有风格提供多 `contextFiles`（`MEMORY.md`、`SOUL.md`、`USER.md`），
  镜像区块统一写入 `MEMORY.md`；适配器 `dispatchCommand` 留空，且演示态强制清空派发命令、不支持自动派发
