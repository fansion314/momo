Mihomomo 1.19.36-1（macOS r1）同步 vernesong/Alpha 快照 `71d02689cfa8433d97fcdf1107924784200da3f2`，包含 MetaCubeX v1.19.36。

- 新增 Naive 入站、出站和 UoT 支持，修复 Linux 双栈套接字的 IPv4 流量漏匹配 UID 和 PROCESS-NAME 规则的问题。
- 保留 Smart、流量历史、每日聚合和 macOS 受保护服务。
- 本次仅更新独立内核，Windows 客户端内置内核随客户端版本更新。

Arch Linux x86_64、macOS 15+ ARM64 和 Windows 10/11 x64 继续提供正式资产与 SHA-256。Arch 包附带签名；macOS 内核采用 ad-hoc 签名。Windows 客户端内置精确配套内核，无需另装。

macOS 用户升级内核与客户端后，请在 Clash Momo“内核设置 → 更新网络服务”完成授权，使受保护副本同步升级。原生 CI 验证不能代替人工 UAC、桌面授权和物理网络验收。
