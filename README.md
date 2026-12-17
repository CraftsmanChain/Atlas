# Atlas · Hardware monitoring for compute clusters

English · [简体中文](README_zh.md) · [MIT license](LICENSE)

Atlas gives operators a cluster-wide view of GPU health, memory, disks and collection coverage. Open a card to inspect affected nodes, hardware events and recovery records.

![Atlas hardware overview with sample data](docs/screenshots/overview-en.png)

## Everyday tasks

- **GPUs** — Check inventory, health scores, ECC errors and XID events.
- **Memory and disks** — Locate affected DIMM slots and review error corrections, drive wear and SMART metrics.
- **Collection and tools** — Find gaps in collection, look up OS IPs by hostname and resolve BMC addresses from OS IPs.

## Local preview

With Go 1.24.10 or later, a C compiler, Node.js 22.13+ and npm installed, run the following from the repository root.

```sh
npm --prefix web ci
npm --prefix web run build
go run ./cmd/server -config configs/local.yaml
```

Open the [local overview](http://127.0.0.1:8080/#/overview). The preview uses its own SQLite database and starts empty until you connect data sources.

**v0.120.162** keeps the v0.120.161 hardware overview and removes failure prediction. This stable edition is maintained independently as v0.x.x.
