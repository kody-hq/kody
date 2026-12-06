# Measure execution-context hop performance

Use the same fixtures before and after a change, on the same machine and origin.
PRs touching `packages/cli/src/execution-context/`,
`packages/worker/src/execution-contexts/`,
`packages/worker/src/open-api/{http-handler,authenticate,capability-proxy}.ts`,
or `packages/cli/src/{capability-proxy,local-execute}.ts` must include the
`compare` table. Update the committed hop budget if the count moved
intentionally, and explain why in the PR. Update the preview baseline when
changing its expected numbers. Do not compare preview milliseconds to
production.

## Run the fixtures

Register and start a daemon on the target origin. Use a scoped API token for
that origin with `org:execute`, `job:read`, `execution_context:execute`, and
`package:execute`, passed in `KODY_API_TOKEN`, not on the command line. Publish
a dedicated benchmark package with the default export in
`benchmarkPackageModule` from
[`fixtures.ts`](../../tools/ec-hop-bench/fixtures.ts) at `./ec-hop-bench`. Use
the same package commit for both sides. The preview E2E provisions its own.

```sh
node tools/ec-hop-bench/run.ts run --origin <origin> --context <context> \
  --package <@scope/bench-package> --cloud --reps 5 --out before.json
# Rebuild/restart the changed daemon or point to the changed preview, then:
node tools/ec-hop-bench/run.ts run --origin <origin> --context <context> \
  --package <@scope/bench-package> --cloud --reps 5 --out after.json
node tools/ec-hop-bench/run.ts compare before.json after.json --tolerance 0.2
node tools/ec-hop-bench/run.ts report --org <slug> --since 2026-12-01T00:00:00Z
```

`noop` measures the execution floor; the read fixtures run 50 serial calls and
10 batches of six parallel calls. The package export runs with fresh source and
then repeats that exact source to revalidate the same cache entry. Add
`--writes` only on local or PR preview origins. It makes 20 serial writes to one
benchmark-only package storage key. Production runs are on demand and do not run
the write fixture. The preview `execution_context_e2e` job gates hop and fixture
call counts; milliseconds are advisory in the job summary. `compare` reports
changes and exits nonzero when hop counts increase or a p50 exceeds the
tolerance.

The JSON captures fixture aggregates only, not package names, context names,
operation keys, user data, or run IDs. Commit preview baselines in
[`performance/`](./performance/) with `preview` and the date in the filename.
See the [preview baseline](./performance/ec-hop-baseline-preview-2026-12-04.md).
Do not commit `report` output: it is for local investigation of real
(potentially private) job names. Never paste private operation keys or raw
records into PRs, docs, or CI summaries.

## Read the run record

For a deeper investigation, turn on **Hop recording** in the context's Daemon
panel or run `kody daemon config set hop-recording on --context <name>`. Only
the operator can turn recording on or off. `kody daemon config show` and
`GET /v1/execution-contexts/{id}` show the state, expiry and time left.
Recording turns off automatically after 24 hours. A run that finishes after
expiry does not produce an artifact.

With recording on, a current daemon sends all individual hop timings after the
run result. The private, per-run R2 artifact has operation keys and timing
fields only, no arguments, queries, secrets, or payloads. It expires after one
day and is removed on run or context deletion. Recording is best effort and a
failed upload never changes the run result. The ordinary timing summary keeps
its existing bounds.

With the same access as the run, read the samples using
`GET /v1/runs/{run_id}?include_hop_samples=true` or:

```sh
node tools/ec-hop-bench/run.ts report --org <slug> --run <run-id>
```

The run record links to the artifact at `metadata.executionContext.hopRecording`
when upload succeeds. Do not share report output; operation keys can identify
private capabilities or exports.

Use `runList` and read `metadata.executionContext.timing`:

- `queueMs`, `setupMs`, `executeMs`, and `daemonMs` describe the daemon
  timeline; `serverMs` and `transitMs` describe the dispatch-to-return window.
  `packageGraphMs` is part of setup. `packageGraphCacheMiss` is `no_entry`,
  `revision_changed`, `no_revision`, or `no_cache`; hits use
  `packageGraphCached: true`.
- `hopCount`, `hopReadCount`, `hopWriteCount`, and `hopFailedCount` cover
  completed or rejected CapabilityProxy requests. A failed request can also be a
  read or a write; requests refused before classifying may be neither. `hopMs`
  is the sum of client hop durations, not elapsed run time. Parallel hops
  overlap. `hopNewConnections` counts connections and `hopConnectMs` is the sum
  of connection setup time. `hopP50Ms` and `hopP95Ms` are percentiles.
- `hopServerMs` sums nonoverlapping server phases for each response; `hopWireMs`
  is the sum of client time minus server time for hops that have server
  measurements. This remainder also includes uninstrumented overhead.
  `hopAccountStateMs` tracks the actual account deletion-state check, including
  checks made within authentication. `hopWriteLeaseMs` excludes the account
  check and execution of the operation. `hopDispatchMs` nests in
  `hopOperationMs`, and `hopLeaseMs` is part of authentication. Do not add
  nested phase totals. `hopAccountP50Ms` is legacy; use the split fields.
- Full recordings include `leaseSessionMs` for work inside run authorization and
  `leaseOutsideSessionMs` for the rest of the lease RPC, including any routing,
  queueing, or transport overhead. Storage set dispatch includes
  `storageAuthorityMs` for package binding and tool setup, `storageLimitMs` for
  the live entitlement read, `storageUsageMs` for outside-bucket usage, and
  `storageSetRpcMs` for the limited write RPC. Within `storageUsageMs`,
  `storageUsageMeterMs` (UserMeter) and `storageUsageInventoryMs` (D1 bucket
  inventory) run in parallel and appear when the usage snapshot is read.
  `storageUsageProbeMs` covers live estimate reads and retries, and appears only
  when buckets need probing. These optional slices are nested and do not add to
  server totals.
- Within `storageSetRpcMs`, `storageSetSetupMs` covers validation and
  registration dispatch (not completion of the asynchronous D1 upsert);
  `storageSetToDoEntryMs` estimates dispatch to StorageRunner method entry using
  the two workers' wall clocks and is omitted if they disagree with the caller's
  RPC interval. `storageSetSqliteMs` brackets the synchronous SQLite transaction
  and size checks; the Workers clock can stay frozen during synchronous work, so
  zero does not establish that SQLite was free. `storageSetPostWriteMs` covers
  caller bookkeeping after RPC resolution, not completion of the asynchronous
  inventory update. Unattributed time can include DO validation, durable write
  confirmation and response transport.
- When a run's first nonempty package graph identifies exactly one package, the
  Worker sends one background no-op to that package's StorageRunner before
  returning the graph. StorageRunner is keyed by owner and storage ID, so a
  graph with multiple packages does not identify which bucket to wake. The
  daemon can start its sandbox and check usage for the first write without
  waiting for the wake. Quota reads remain fresh for each hop. Inspect the run's
  first limited package storage set: `storageWakeSeenBeforeWrite` is true if the
  same StorageRunner instance received that run's wake before entering the
  write, and `storageWakeToWriteMs` is the elapsed time on that instance's
  clock. False means the instance had no matching wake at entry. It does not
  distinguish an ineligible run, a pending or failed wake, or loss of the marker
  when the instance was recycled or its bounded in-memory history filled.
  Missing fields mean the check was not reported, for example by an older
  daemon. Neither marker adds to server totals.
- Within `storageUsageInventoryMs`, `storageInventorySqlMs`,
  `storageInventoryRegion`, `storageInventoryPrimary`, and
  `storageInventoryRowsRead` describe the last successful D1 result when
  supplied by D1. `storageInventoryRetryCount` and `storageInventoryBackoffMs`
  count the app retries and their scheduled delays.
  `storageInventoryD1RetryCount` is D1's automatic retries for the successful
  binding call, if reported; it excludes failed binding calls.
- `hopOps` ranks up to 20 operation keys by total sampled time, plus `other`.
  `hopSlowest` keeps up to ten slow hops with run-relative start offsets.
  Together these lists occupy at most 8 KiB. Operation keys contain no arguments
  or queries. `hopSamplesDropped` counts requests past the 2,000-sample cap;
  whole-run counters and sums still include those requests.
- Failed and deadline runs can also carry timings. Explicit cancel only keeps
  timing if the daemon's acknowledgement is available before the terminal record
  is written; cancel never waits for this. A lost daemon is marked
  `metadata.executionContext.timingMissing: "daemon_lost"`, distinct from an
  older daemon that does not report timing.

Cloud executes do not make CapabilityProxy HTTP hops. Comparable fixture
per-call time is measured inside the module on both targets.
`metadata.cloudCalls` additionally reports hosted call phase sums, counts and
medians. Cloud account and lease phases cover work performed inside the call,
not any enclosing execute request lease. Those phases can nest in operation and
dispatch. HTTP wire, connection and run-lease timing do not apply to cloud.
