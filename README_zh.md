# Atlas · 算力集群硬件观测

简体中文 · [English](README.md) · [MIT 许可](LICENSE)

Atlas 是面向运维团队的集群硬件看板。总览展示 GPU 健康度、内存条数、硬盘数量和采集覆盖率。点击卡片可查看异常节点、硬件事件与恢复记录。

![Atlas 中文总览，使用示例数据](docs/screenshots/overview-zh.png)

## 常用功能

- **GPU**　查看设备清单、健康评分、ECC 和 XID 事件。
- **内存与硬盘**　定位异常槽位，核对纠错记录、硬盘磨损和 SMART 指标。
- **采集与工具**　检查采集缺口，按主机名查询系统 IP，按系统 IP 查询 BMC 地址。

## 本地预览

准备 Go 1.24.10 或更高版本、C 编译器、Node.js 22.13+ 和 npm，在仓库根目录执行以下命令。

```sh
npm --prefix web ci
npm --prefix web run build
go run ./cmd/server -config configs/local.yaml
```

打开 [本地总览](http://127.0.0.1:8080/#/overview)。默认使用独立的 SQLite 库，接入数据源前页面为空。

**v0.120.162** 以 v0.120.161 的硬件总览为基线，移除故障预测模块。此后按 v0.x.x 独立维护。
