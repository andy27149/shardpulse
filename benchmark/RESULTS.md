# ShardPulse Real Empirical Benchmark Results

- **Measured At:** 2026-12-29T02:31:11.545Z
- **Node.js Version:** v26.13.1
- **Workers:** 4 concurrent runners
- **Workload:** 32 skewed E2E specs (clustered heavy `01-billing/` + medium `02-dashboard/` + fast `03-auth/` & `04-settings/`, total serial work = 8430 ms, theoretical 4-worker lower bound = 2108 ms)
- **Server Memory Footprint (RSS during benchmark):** **75 MB**

| Mode | Wall-Clock Time (ms) | Worker Times (ms) | Balance Efficiency | Speedup vs Static |
| :--- | ---: | :--- | ---: | ---: |
| **Playwright Static (`--shard=1/4..4/4`)** | **5878 ms** | `[5878, 1887, 564, 340]` | 36.9% | Baseline |
| **ShardPulse Dynamic (Cold Run #1)** | **3331 ms** | `[3327, 3309, 3320, 3309]` | 99.7% | **-43.3%** |
| **ShardPulse Dynamic LPT (Warm Run #2)** | **3172 ms** | `[3172, 3164, 3142, 3162]` | 99.6% | **-46%** |

> All numbers above were measured live by `node benchmark/run-benchmark.mjs` executing real concurrent worker loops over HTTP against SQLite WAL (no synthetic estimates).
