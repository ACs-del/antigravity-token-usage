---
name: token-usage
description: 打开 Codex 风格的 Antigravity Token 使用量个人主页与热力图面板。当用户想查看累计 Token、用量峰值、最长任务用时、连续活跃天数、每日点阵图或模型消耗分布时使用。
---

# Token 用量主页（Codex 风格）

当用户询问自己的 Antigravity Token 使用量、想打开 Token 用量主页、查看每日活动热力图或按模型拆解 Token 消耗时：

1. 直接调用 MCP 服务 `antigravity-token-usage_dashboard` 的工具 `open_token_usage`（参数可选：`year`、`metric` 为 `"total" | "uncached" | "output"`、`timeZone`）。
2. 工具返回后，Antigravity 会自动以交互式 UI 展示 Codex 风格的个人主页、5 项核心指标、实时配额条、53 周圆点热力图以及默认展开的模型消耗分布与高消耗会话 Top 10；同时可向用户简洁播报关键数据。
3. 提醒用户也可以直接从 **左侧导航栏「Token 用量」**（全屏主页）或 **右侧辅助栏 `+` 菜单「Token 用量」** 随时打开。
