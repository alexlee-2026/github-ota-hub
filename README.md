# OTA 升级监控中心 · GitHub 云端托管演示

本项目演示"用 GitHub 作为云端服务器"的完整链路：GitHub Pages 托管科技感大屏，
仓库同时托管 Windows 上位机升级包与 N32G457 固件版本数据，供各端在线检查与下载升级。

## 仓库结构

```
index.html                  大屏主页（GitHub Pages 入口）
css/style.css               深色科技风样式（零外部依赖）
js/dashboard.js             时钟、雷达、趋势图、版本加载脚本
versions/windows.json       Windows 上位机版本清单
versions/firmware.json      N32G457 固件版本清单
releases/windows/           Windows 升级包存放目录
releases/firmware/          固件二进制存放目录
```

## 在线访问

GitHub Pages 地址：`https://alexlee-2026.github.io/github-ota-hub/`

## 版本数据契约

版本 JSON 由各端读取，字段说明：

- `version`：语义化版本号，如 `1.1.0`
- `versionCode`：整数版本号，便于程序比较大小
- `releaseDate`：发布日期
- `changelog`：更新说明数组
- `package.path`：升级包在仓库内的相对路径
- `package.sha256`：升级包校验值，留空表示演示阶段跳过校验

## 更新网页与版本

修改 `repo-staging` 中对应文件后推送到 main 分支即可；
Pages 会自动重新发布，版本 JSON 变更后大屏刷新即显示新版本号。
