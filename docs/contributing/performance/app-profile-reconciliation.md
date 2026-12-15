# App-profile publish reconciliation benchmark

Run on Node 26 from the repository root:

```sh
KODY_PROFILE_PUBLISH_BENCHMARK=1 npx vitest run --disableConsoleIntercept \
  packages/worker/src/repo/app-profile-publish-cost.node.test.ts
```

The synthetic fixture invokes the same staged scan and grants handlers as
isolated publish. It uses 160 extra files (about 4.3 MiB), 30 dependencies,
2,232 declared needs and mappings, 1,600 credentials, and 1,630 resulting
grants. D1 and KV are local fakes. Heap is the largest increase from the start
of a step observed at step, KV, and database read boundaries. It is not an
isolate memory measurement and can miss allocations between samples.

| Step                                                   | Node CPU ms before / after | Sampled heap increase MiB before / after | APP_DB statements before / after | Grant write statements before / after |
| ------------------------------------------------------ | -------------------------: | ---------------------------------------: | -------------------------------: | ------------------------------------: |
| Scan                                                   |                  139 / 139 |                              16.4 / 27.8 |                          60 / 60 |                                 0 / 0 |
| First grants reconciliation                            |              2,156 / 1,583 |                            124.3 / 111.0 |                      3,772 / 412 |                           3,261 / 170 |
| Unchanged republish (median of three)                  |                  880 / 203 |                              33.6 / 19.8 |                      3,771 / 241 |                             3,261 / 0 |
| Same-commit republish after adding a mapped credential |                  611 / 205 |                               53.7 / 6.4 |                      3,773 / 411 |                           3,263 / 170 |

- Both operations reconstructed the full staged tree in three KV reads. In the
  grants step this took 2 to 7 ms of Node CPU, so it was not a dominant CPU cost
  for this fixture. The benchmark does not isolate the tree's heap cost.
- Grant reconciliation issued 93 credential-list statements before and 34 after.
  It now reuses the shared org and publisher candidates across packages and
  indexes mappings by need key and candidates by provider and package Key name.
  Before indexing, each need searched the full mapping and candidate lists. The
  table measures the combined changes, not the CPU of either optimization in
  isolation.
- Identical grants no longer get rewritten. When grants change, their
  replacement remains atomic and uses multi-row inserts within D1's
  per-statement bind limit. Audit writes are separate from the APP_DB counts.
- Dependency manifests, saved needs and source snapshots still use the same read
  paths: grants reconciliation used 93 KV reads on the first invocation and 63
  on each republish, both before and after. These are remaining costs, not
  evidence that further batching is necessary for this fixture.

Production caller logs identified three compute-limit failures in the grants
step over five days. Nearby platform logs did not correlate those failures to a
CPU or memory outcome or expose the affected packages' sizes. The local
improvement is not a measurement of production isolate headroom.
