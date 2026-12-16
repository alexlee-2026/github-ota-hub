# github-ota-hub / repo-staging

## 目录职责

待推送到 GitHub 仓库的静态站点源：科技感大屏 index.html + 深色样式 + 版本数据 JSON，推送后由 Pages 对外发布。

## 当前进展

  - [x] 大屏主页 index.html（零外部依赖）
  - [x] 版本数据契约 windows.json / firmware.json
  - [x] 网页与数据已推送，外网实测 200
  - [x] 填充升级包 SHA256：version=1.2.0 / versionCode=3 / 68,608 字节 /
        SHA-256 `8e2e36a43af5c7ce966f919bd46b5a8ba0439bfe1d42cb0aff14b87fff7e8f94`
  - [x] 大屏数据真实化：版本、文件清单、校验状态、日志全部读取 versions/*.json

## 大屏数据真实化（本轮变更）

页面不再包含任何模拟指标、随机雷达节点或模拟事件日志：

- 左栏“云端清单概览”：显示 windows.json 的 version / versionCode / releaseDate / schemaVersion，
  以及 firmware.json 的 version / releaseDate / schemaVersion；
- 左栏“云端文件及版本号”表：分别列出两份清单的 version 与各自 files[] 的 name + version；
- 中栏雷达：只保留同心圆与扫描扇形作为科技装饰，caption 明确标注为装饰视图；
  中栏版本初值为“读取中”，由真实清单覆盖；“云端数据源”显示 GitHub 仓库名；
- 日志右侧巡检雷达：同心圆与扫描扇形为 CSS 装饰，节点状态取自 state/ota_client_state.json
  真实上报，无随机节点；offline 显示“待上报”且节点置暗，其余状态显示真实状态中文、
  客户端版本与最近检查时间，snoozed 附稍后提醒到期时刻；
- 右栏版本卡片与更新说明：从 versions/*.json 实时读取；校验徽标按 package.sha256/size
  显示“完整性校验：已启用（N B）”或“未配置/待发布”；
- 右栏“下发文件清单”与“客户端文件和版本号列表”：逐项显示 name/version/target/delivered/size/sha256，
  长摘要截断显示并在 title 中保留全文；固件项 size=0 显示“未配置/待发布”；
- 右栏“实时升级日志”：全部由真实字段生成（清单读取、版本比对、校验配置、逐项下发状态、读取失败兜底），
  每 60 秒随清单重拉，仅当内容变化时才追加，保留最近 60 条；
- 底栏：标注真实数据源 `github.com/alexlee-2026/github-ota-hub` 与读取方式；
- 断网时表格写“云端数据不可用”并保留上次版本卡片内容，页面不会空白。

所有来自 JSON 的文本均通过 `createElement + textContent` 写入；fetch 使用相对路径 + `?t=` 时间戳 + `cache: 'no-store'` 绕过 CDN 缓存。页面中不再出现模拟统计数字或模拟日志字样。

## 产出清单

- index.html — 大屏主页（云端清单概览 + 雷达装饰 + 真实文件表与日志）
- css/style.css — 深色科技风样式（表格、校验徽标、摘要单元格）
- js/dashboard.js — 时钟 / 真实清单读取 / 云端文件表 / 客户端文件表 / 校验徽标 / 真实日志
- versions/windows.json / firmware.json — 版本清单（本轮未改动，仍是正式口径）
- releases/windows/、releases/firmware/ — 升级包目录（本轮未改动）

## 本地完全自洽说明

`windows-updater/run_local.py` 会把本目录复制到 `_work/local_debug/site/`，并在该副本中
编译一个内嵌 `127.0.0.1:8768` 端点的 1.2.0 包、按该包真实 size/sha256 回填清单副本；
升级后重启仍连本地服务，显示 1.2.0 已是最新。本目录的 `versions/*.json` 与
`releases/` 下的正式包始终原样保留，供将来推送外网使用。

## 流程图

```mermaid
flowchart LR
  A[修改 repo-staging 源文件] --> B[push_to_github.py 推送 main]
  B --> C[Pages 自动重新发布]
  C --> D[大屏从 versions/*.json 读取并刷新]
```

## 移植 / 迁移记录

| 来源 | 目标 | 状态 | 说明 |
| --- | --- | --- | --- |
（无外部迁移；本地源 → GitHub 仓库 main 分支 → Pages 发布）

> 最后更新：2026-12-16 — 大屏全面真实化（清单概览、两张文件表、校验徽标、真实日志），本地自洽说明补充；清单与发布包保持正式口径未改
