# Atlas · Observability for AI compute clusters

English · [简体中文](README_zh.md) · [MIT license](LICENSE)

Atlas helps operators trace a cluster-wide health change to a node and a device. When GPU health drops, check collection coverage first, then inspect the affected cards, ECC or XID events, and recovery records. This helps distinguish hardware faults from gaps in monitoring.

![Atlas overview with GPU health, memory, disks, collection coverage and GPU events on sample data](docs/screenshots/overview-en.png)

## What works today

| Area | Status | Capabilities |
| --- | --- | --- |
| Hardware | Partial | Inspect GPU inventory and health scores, DIMM and slot faults, disk SMART metrics and event history. |
| Monitoring | Partial | Connect a Prometheus-compatible source and check scrape targets, freshness, gaps and coverage. |
| AIOps | Partial | Review rule matches, fault reports and resolution records. The AI assistant is under development. |
| Operator tools | Partial | Look up OS IPs by hostname and BMC addresses by OS IP, individually or in batches. |
| Predictive maintenance | Collecting data | Gather device observations, failure examples and repair feedback for offline evaluation. Risk rankings do not estimate failure probabilities or authorize automatic isolation. |

## Run locally

Install Go 1.24.10 or later, a C compiler for CGO, Node.js 22.13+ and npm.

```sh
git clone https://github.com/CraftsmanChain/Atlas.git
cd Atlas
npm --prefix web ci
npm --prefix web run build
go run ./cmd/server -config configs/local.yaml
```

Open the [local overview](http://127.0.0.1:8080/#/overview). The [local configuration](configs/local.yaml) uses SQLite with no cluster connection. The screenshot uses sample data. A new instance starts empty until you connect monitoring and supply hardware reports.

## Roadmap

### Lossless RDMA networks

We plan to correlate both ends of each path, from the server NIC through optical transceivers and fiber cables to the switch port. This should help operators locate the source of a communication slowdown.

| Layer | Planned signals |
| --- | --- |
| Physical link | Optical transmit and receive power, module temperature, link flaps, bit errors at both cable ends, corrected and uncorrectable FEC errors |
| Network devices | Switch port traffic, queue occupancy, drops, PFC pause duration and ECN marks |
| Server NICs and RoCEv2 stack | Port state, RDMA throughput, congestion notification packets (CNPs), retries, timeouts and queue pair (QP) errors |

Proposed rules will account for link speed, workload, duration and evidence from both endpoints. **Normal** means the link is up and metrics stay within baseline. **Abnormal** covers sustained congestion or rising correction rates. **Fault** covers link loss or uncorrectable errors accompanied by failed communication. Missing telemetry will be flagged separately. Thresholds and recovery rules still need field validation.

### Linux kernel observability

We plan to align scheduling latency, CPU run queues, memory pressure and OOM events, block I/O latency, network softirqs and driver errors with GPU and RDMA events on the same node and timeline. The goal is to explain slow or interrupted training jobs.

## Releases and contributions

- Starting with **v1.0.0**, GitHub `main` carries v1.x.x and predictive maintenance research.
- The [stable branch](https://github.com/CraftsmanChain/Atlas/tree/codex/gitlab-v0) tracks the GitLab v0.x.x edition. The two lines ship independently.

[Issues](https://github.com/CraftsmanChain/Atlas/issues) and pull requests are welcome. Include reproduction steps and sanitized examples. Before submitting, run `make test`, `npm --prefix web test`, `npm --prefix web run lint` and the web build above.
