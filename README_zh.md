# Atlas · AI 算力集群全景观测

[English](README.md) · 简体中文 · [MIT 许可](LICENSE)

Atlas 是面向 AI 算力集群的全栈观测平台。它观测 GPU 和 CPU 裸金属服务器的硬件状态，评估监控数据的可用性，并逐步将 Kubernetes（K8s）集群与容器、网络设备与链路、Linux 内核纳入集群全景视图。

![Atlas 中文总览，展示 GPU 健康度、内存、硬盘、采集覆盖率和事件列表，使用示例数据](docs/screenshots/overview-zh.png)

## 当前能力

| 方向 | 进展 | 可以做什么 |
| --- | --- | --- |
| 硬件观测 | 已部分实现 | 查看 GPU 资产与健康评分、内存条和槽位异常、硬盘 SMART 指标及事件历史。 |
| 监控观测 | 已部分实现 | 接入 Prometheus 兼容数据源，核对采集目标、数据新鲜度、指标缺口和覆盖率。 |
| 智能运维 | 已部分实现 | 查看规则命中、故障报告与处置记录。AI 助手仍在开发中。 |
| 常用工具 | 已部分实现 | 按主机名查系统 IP，按系统 IP 查 BMC 地址，支持批量查询。 |
| 预测性维护 | 数据积累中 | 积累设备观测、故障样本与维修反馈，离线评估风险排序。 |

## 本地运行

需要 Go 1.24.10 或更高版本、支持 CGO 的 C 编译器，以及 Node.js 22.13+ 和 npm。

```sh
git clone https://github.com/CraftsmanChain/Atlas.git
cd Atlas
npm --prefix web ci
npm --prefix web run build
go run ./cmd/server -config configs/local.yaml
```

## 后续规划

### RDMA 无损网络全景观测

计划沿服务器网卡、光模块、光纤线缆到交换机端口的路径关联两端数据，帮助定位通信性能下降的具体环节。

| 层次 | 计划观测的指标 |
| --- | --- |
| 物理链路 | 光模块收发光功率、温度、链路抖动、线缆两端的误码及 FEC 纠错和不可纠错计数 |
| 网络设备 | 交换机端口流量、队列水位、丢包、PFC 暂停时长与 ECN 标记 |
| 服务器网卡与 RoCEv2 协议栈 | 网卡端口状态、RDMA 吞吐、拥塞通知包（CNP）、重传、超时和队列对（QP）错误 |

计划按链路速率和负载建立基线，结合持续时间和两端证据判定状态。**正常**表示链路在线且指标处于基线范围。**异常**包括持续拥塞或纠错速率升高。**故障**包括链路中断，或不可纠错错误伴随通信失败。采集缺失单独标记，阈值和恢复规则待实测验证。

### 内核全景观测

计划关联 Linux 调度延迟、CPU 运行队列、内存压力与 OOM、块设备 I/O 延迟、网络软中断和驱动错误，按节点和时间对齐 GPU 事件及 RDMA 指标，帮助排查训练任务变慢或中断的原因。

## 版本与贡献

- **v1.0.0** 起，GitHub `main` 维护 v1.x.x，包含预测性维护研究代码。
- [稳定分支](https://github.com/CraftsmanChain/Atlas/tree/gitlab-v0) 维护 v0.x.x，与 GitLab 稳定版对应。两条线独立更新。

欢迎提交 [Issue](https://github.com/CraftsmanChain/Atlas/issues) 或 Pull Request。请附上复现步骤和脱敏后的样例。提交前运行 `make test`、`npm --prefix web test`、`npm --prefix web run lint` 和前端构建。
