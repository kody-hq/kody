# Execution-context hop baseline: preview, December 4, 2026

Use the interleaved results for the three timed context-hop fixtures. Use the
initial snapshot for matched cloud-versus-context comparisons and for the no-op
and package-export fixtures, which the interleaved run does not cover. These are
advisory preview measurements, not production targets.

- [Interleaved context results](./ec-hop-baseline-preview-interleaved-2026-12-04.json):
  serial reads, parallel reads, and serial writes. Three rounds alternated the
  main and branch daemons on the same preview after removing a duplicate
  request-body parse from the branch daemon. The JSON pools 15 branch runs per
  fixture. Hop counts match the initial context snapshot.
- [Initial cloud and context results](./ec-hop-baseline-preview-2026-12-04.json):
  five repetitions per fixture and target on the same PR preview, with a daemon
  built before the fix. Includes timing, phase, and cache aggregates.

Call percentiles pool individual calls; run percentiles pool runs. At 15 runs,
nearest-rank p95 is the maximum. Package exports execute inside the sandbox and
can be faster than clock resolution. A reported call time of zero does not mean
the run took zero time.

For commands and metric definitions, see
[Measure execution-context hop performance](../execution-context-performance.md).
