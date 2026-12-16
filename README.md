# github-ota-hub / repo-staging

## 目录职责

待推送到 GitHub 仓库的静态站点源：科技感大屏 index.html + 深色样式 + 版本数据 JSON，推送后由 Pages 对外发布。

## 当前进展

  - [x] 大屏主页 index.html（零外部依赖）
  - [x] 版本数据契约 windows.json / firmware.json
  - [x] 网页与数据已推送，外网实测 200
  - [ ] 填充升级包 SHA256

## 产出清单

- index.html — 大屏主页
- css/style.css — 深色科技风样式
- js/dashboard.js — 时钟/雷达/趋势/版本加载
- versions/windows.json / firmware.json — 版本清单
- releases/windows/、releases/firmware/ — 升级包目录

## 流程图

```mermaid
flowchart LR
  A[修改 repo-staging 源文件] --> B[push_to_github.py 推送 main]
  B --> C[Pages 自动重新发布]
  C --> D[大屏刷新显示新版本]
```

## 移植 / 迁移记录

| 来源 | 目标 | 状态 | 说明 |
| --- | --- | --- | --- |
（无外部迁移；本地源 → GitHub 仓库 main 分支 → Pages 发布）

> 最后更新：2026-12-16 — 按现行规范补齐内容（无损整改，仅改文档）
