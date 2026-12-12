Mihomomo 1.19.35-1（macOS r1）同步 vernesong/Alpha 快照 `cdd2e4032ec8210f9d900a3fa5833cde29952cab`，包含 MetaCubeX v1.19.35。

- 修复 Linux 进程名与路径规则偶发漏匹配，以及 DIRECT UDP 源端口碰撞导致的自环。
- 改进 Hysteria2 IPv6 跳端口链接转换，保留 Smart、流量历史、每日聚合、关闭写入预算及 macOS 受保护服务。
- 本次仅更新独立内核，Windows 客户端内置内核随客户端版本更新。

Arch Linux x86_64、macOS 15+ ARM64 和 Windows 10/11 x64 继续提供正式资产与 SHA-256。Arch 包附带签名；macOS 内核采用 ad-hoc 签名。Windows 客户端内置精确配套内核，无需另装。

macOS 用户升级内核与客户端后，请在 Clash Momo“内核设置 → 更新网络服务”完成授权，使受保护副本同步升级。原生 CI 验证不能代替人工 UAC、桌面授权和物理网络验收。
