# Execution-context hop baseline: preview, December 4, 2026

## Interleaved context refresh

Use the
[interleaved preview baseline](./ec-hop-baseline-preview-interleaved-2026-12-04.json)
for the three timed hop fixtures. After removing the duplicate request-body
parse from the daemon, we ran three rounds alternating the main and branch
daemons on the same preview. Each round ran five repetitions per fixture and
daemon. The table pools the 15 branch repetitions per fixture.

| Fixture             | Hops / calls per run | Wall ms p50 / p95 | Execute ms p50 / p95 | Call ms p50 / p95 |
| ------------------- | -------------------: | ----------------: | -------------------: | ----------------: |
| serial-reads-50     |              50 / 50 | 10816.4 / 13074.4 |      8684.0 / 9220.0 |     168.0 / 199.0 |
| parallel-reads-6x10 |              60 / 60 |   4548.3 / 7213.6 |      2287.0 / 4910.0 |     179.0 / 256.0 |
| serial-writes-20    |              20 / 20 |   8176.4 / 8741.2 |      5658.0 / 6198.0 |     262.0 / 498.0 |

Call percentiles pool individual calls. Run percentiles pool runs; at 15 runs,
nearest-rank p95 is the maximum. Hop counts remained unchanged.

## Initial cloud and context snapshot

Five repetitions per fixture and target on the same PR preview, with a daemon
built before the hot-path fix. The
[original JSON](./ec-hop-baseline-preview-2026-12-04.json) also includes phase
and cache aggregates. These times are advisory preview measurements, not
production targets.

| Fixture               | Target  | Hops | Calls | Wall ms p50 / p95 | Call ms p50 / p95 |
| --------------------- | ------- | ---: | ----: | ----------------: | ----------------: |
| noop                  | context |    0 |     0 |   1996.3 / 2176.8 |               n/a |
| noop                  | cloud   |    0 |     0 |   1906.9 / 2769.2 |               n/a |
| serial-reads-50       | context |   50 |    50 | 11136.6 / 12663.5 |     164.0 / 282.0 |
| serial-reads-50       | cloud   |    0 |    50 |   6909.2 / 7149.0 |      94.0 / 111.0 |
| parallel-reads-6x10   | context |   60 |    60 |  8354.1 / 10445.6 |     189.0 / 513.0 |
| parallel-reads-6x10   | cloud   |    0 |    60 |   3183.1 / 4178.5 |     107.0 / 132.0 |
| serial-writes-20      | context |   20 |    20 | 10171.0 / 13863.6 |     278.0 / 591.0 |
| serial-writes-20      | cloud   |    0 |    20 |   3630.9 / 5903.4 |       49.0 / 55.0 |
| package-export-fresh  | context |    0 |     1 |   2462.1 / 2556.9 |         0.0 / 0.0 |
| package-export-fresh  | cloud   |    0 |     1 |   4478.3 / 5033.8 |         0.0 / 0.0 |
| package-export-repeat | context |    0 |     1 |   2426.7 / 3777.8 |         0.0 / 0.0 |
| package-export-repeat | cloud   |    0 |     1 |   2313.3 / 2609.6 |         0.0 / 0.0 |

Package export calls execute inside the sandbox and can be faster than clock
resolution. A reported call time of zero does not mean the run took zero time.
