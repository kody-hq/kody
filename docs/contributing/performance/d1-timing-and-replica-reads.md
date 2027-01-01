# Production timing and D1 replica reads

Sample `Server-Timing` without changing production data. For local measurements,
see [Web app performance](../app-performance.md).

## Read Server-Timing

```bash
curl -s -o /dev/null -D - https://kody.codes/<path> | grep -i server-timing
pnpm run site-perf --url https://kody.codes/ --json
```

`ssr` is the time the Worker spent rendering. The
[D1 timing helper](../../../packages/worker/src/d1-round-trip-timing.ts)
reports:

| Field         | Meaning                                                                                                                            |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `d1`          | Summed wall time of instrumented D1 round trips, with the count in `desc`.                                                         |
| `d1-reported` | Wall time for calls with D1 metadata (`all`, `run`, `batch`; not `first`).                                                         |
| `d1-sql`      | Reported SQL time for those calls. When available, serving locations and roles appear in `desc` (for example, `WNAM-SJC-primary`). |

Subtract `d1-sql` from `d1-reported` for time outside the reported SQL: travel,
queueing, and any attempts D1 retried. D1 reports SQL time for the last attempt
only. Compare several samples rather than relying on the cold first request
after a deploy. [Weekly site performance](../weekly-site-perf.md) tracks landing
page budgets; [`/health`](../control-kody.md) shows which commit is live.

## Write paths and replica reads

When the `d1-replica-reads` rollout selects a request, its code opts in with
`allowReplicaReads` where a stale read cannot decide a write:

| Request class                                            | Opts in                                                                                                                                   |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Plain GET and HEAD pages                                 | [route policy](../../../packages/worker/start/server/route-method-policy.ts)                                                              |
| GET server functions                                     | [server function entry](../../../packages/worker/start/http-entry.ts)                                                                     |
| POST server functions that only read                     | their handler, on the reviewed list in the [guard test](../../../packages/worker/start/server/replica-read-server-functions.node.test.ts) |
| `/mcp` `search`, `tools/list`, `server/discover`, `ping` | [`handleMcpRequest`](../../../packages/worker/src/mcp-auth.ts), stateless lane only                                                       |

Everything else reads the primary: pages with server handlers, mutating server
functions, `execute`, `api`, legacy-lane (Durable Object) MCP, and any batch
with a write. A POST is eligible only with a `content-length` of 64 KiB or less:
[`renderWithReplicaReads`](../../../packages/worker/src/d1-replica-reads.ts)
clones it before the first run so a primary rerun gets the same body. The
[replica routing tests](../../../packages/worker/src/d1-replica-reads.node.test.ts)
verify that non-opted-in requests use the primary even while a page can still
see stale membership, and the
[coverage tests](../../../packages/worker/src/d1-replica-reads-coverage.node.test.ts)
cover POST server functions and MCP calls.

- **Use POST for writes.** Until the render returns its response, a failed
  replica read or a write attempted after a replica read causes a rerender on
  the primary; later work, such as header preparation, is not retried. The
  [retry tests](../../../packages/worker/src/d1-replica-reads.node.test.ts)
  verify that the Worker logs the reason, adds `d1-primary-retry` to
  `Server-Timing`, and does not execute the attempted write on the first run.
- **Preserve primary retries.** In a catch block that returns fallback data,
  call
  [`rethrowD1ReplicaRetry(error)`](../../../packages/worker/src/d1-replica-reads.ts)
  first. It rethrows a `D1ReplicaReadWriteError` or any error when the request
  has a pending retry. See the
  [approval bundle handler](../../../packages/worker/start/server/approval-bundles.ts).
- **Run self-contained writes on the primary.** Use
  [`runOnD1Primary`](../../../packages/worker/src/d1-replica-reads.ts) for
  telemetry or a decision the primary statement makes on its own, and for a read
  that must see the latest write: the sign-out revocation check runs on the
  primary when `readsD1Replica()` says the request reads a replica. The
  [search rate-limit test](../../../packages/worker/src/search-rate-limit.node.test.ts)
  verifies that MCP search takes its slot on the primary without rerunning a
  replica-backed request.
- **Expect lag across browsers.** An eligible read carrying its own write's
  `kody_d1` cookie (60-second lifetime) starts with the primary's bookmark. The
  [same-browser test](../../../packages/worker/src/d1-replica-reads.node.test.ts)
  verifies that the bookmarked read sees the write while an unbookmarked read
  can lag until replication catches up.

### MCP consistency model

MCP clients send no cookies, so `/mcp` calls cannot carry a `kody_d1` bookmark.
Instead every selected MCP call starts its D1 session with `first-primary`: the
first read goes to the primary and later reads in the call only use a replica
that has caught up to that read's bookmark.

- **Within a call.** A read-only call that writes throws before the write runs
  and reruns on the primary (an SSE reply is read to the end first, see
  `settleReplicaReadResponse`). A write tool never opts in, so it reads and
  writes the primary.
- **Across calls.** A write committed by one call is visible to the first read
  of any later call, from any client or session, so a write followed by a read
  in the next call cannot miss it. The cost is one primary read per read-only
  call. That is the chosen tradeoff: without a cookie, the Worker has no
  bookmark from the client's last write, and a per-session bookmark would need a
  Durable Object or KV round trip on every call (and still miss writes from
  another session). One primary read buys read-your-writes for every client, and
  the call's later reads still use a caught-up replica.
- **Bookkeeping.** Connection stamps, session analytics, the first-search stamp,
  and the search rate-limit slot use `runOnD1Primary`, so they neither send a
  read-only call back to the primary nor decide anything from a replica.
