# ShardPulse 4-Worker Scheduling Benchmark Results

- **Measured At:** 2026-12-29T11:09:38.791Z
- **Node.js Version:** v26.13.1
- **Workers:** 4 concurrent runners
- **Workload:** 32 simulated skewed specs (1:50 time-scaled delays: clustered heavy `01-billing/` + medium `02-dashboard/` + fast `03-auth/` & `04-settings/`, total serial work = 8430 ms, theoretical 4-worker lower bound = 2108 ms)
- **Server Memory Footprint (idle/sharding RSS during benchmark):** **77 MB**

| Mode | Wall-Clock Time (ms) | Worker Times (ms) | Balance Efficiency | Speedup vs Static |
| :--- | ---: | :--- | ---: | ---: |
| **Playwright Static (`--shard=1/4..4/4`)** | **5870 ms** | `[5870, 1888, 550, 330]` | 36.8% | Baseline |
| **ShardPulse Dynamic (Cold Run #1)** | **2279 ms** | `[2279, 2226, 2234, 2231]` | 98.4% | **-61.2%** |
| **ShardPulse Dynamic LPT (Warm Run #2)** | **2214 ms** | `[2209, 2214, 2211, 2209]` | 99.9% | **-62.3%** |

> Measured live by `node benchmark/run-benchmark.mjs` executing real concurrent HTTP leasing against SQLite WAL over 1:50 time-scaled simulated spec timings.
