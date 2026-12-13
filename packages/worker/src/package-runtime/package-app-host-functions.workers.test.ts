import { personIdFromStored } from "@kody-internal/shared/owner-person-ids.ts";
import { env } from "cloudflare:workers";
import { expect, test, vi } from "vitest";
import { setupServedPackageApp } from "#worker/test-support/served-package-app.ts";
import { packageAppDispatchTimingHeader } from "./package-app-diagnostics.ts";
import { endPackageAppVisit } from "./package-app-visit-ticket.ts";

/**
 * `kody.appRateLimit`, `kody.appSpendGet` and `kody.appPublisherGet` are
 * host functions, not capabilities: a saved app reaches them through
 * `kody:runtime` without declaring them in `kody.app.capabilities`.
 */

const appSource = `import { kody } from 'kody:runtime'
export default {
	async fetch() {
		const msg = (e) => String(e?.message ?? e).slice(0, 300)
		const out = {}
		try { out.limit = await kody.appRateLimit({ key: 'visits', limit: 1, windowSeconds: 3600 }) } catch (e) { out.limitError = msg(e) }
		try { out.publisher = await kody.appPublisherGet({}) } catch (e) { out.publisherError = msg(e) }
		try { out.spend = await kody.appSpendGet({}) } catch (e) { out.spendError = msg(e) }
		try { out.me = await kody.metaGetCurrentUser({}) } catch (e) { out.meError = msg(e) }
		return Response.json(out)
	},
}`;

test("imported waitUntil keeps a completed response visit live until its work settles", async () => {
  const t = await setupServedPackageApp({
    appSource: `import { waitUntil } from 'cloudflare:workers'
			let releaseWork = null
			export default {
				fetch(request) {
					if (request.headers.has('x-test-release-work')) {
						releaseWork?.()
					} else {
						// Keep a live timer in this request's IoContext until the release
						// request arrives so workerd does not abort waitUntil with
						// "Promise will never complete."
						waitUntil(
							new Promise((resolve) => {
								const fallback = setTimeout(resolve, 30_000)
								releaseWork = () => {
									clearTimeout(fallback)
									resolve()
								}
							}),
						)
					}
					return new Response(null, { status: 204 })
				},
			}`,
  });
  let nonce: string | null = null;
  const response = await t.fetchApp({
    visitor: {
      userId: personIdFromStored(t.ownerId),
      username: t.username,
      role: "owner",
    },
    onVisit: (value) => {
      nonce = value;
    },
  });
  expect(response.status).toBe(204);
  expect(
    response.headers.get(packageAppDispatchTimingHeader)?.split(";")[3],
  ).toMatch(/^\d+,\d+,\d+$/);
  expect(nonce).not.toBeNull();
  const findVisit = () =>
    env.APP_DB.prepare(
      "SELECT work_pending, response_done FROM package_app_visits WHERE nonce = ?",
    )
      .bind(nonce)
      .first();
  try {
    expect(await findVisit()).toEqual({ work_pending: 1, response_done: 0 });
    await endPackageAppVisit(env.APP_DB, nonce);
    await expect
      .poll(findVisit, { timeout: 5000 })
      .toEqual({ work_pending: 1, response_done: 1 });
  } finally {
    await t.fetchApp({
      visitor: null,
      inboundHeaders: { "x-test-release-work": "1" },
    });
  }
  await expect.poll(findVisit, { timeout: 5000 }).toBeNull();
});

test("a served app cannot invoke an unknown capability even if it declares the name", async () => {
  const t = await setupServedPackageApp({
    capabilities: ["notAnExampleCapability"],
    appSource: `import { kody } from 'kody:runtime'
			export default {
				async fetch() {
					try {
						await kody.notAnExampleCapability({})
						return Response.json({ called: true })
					} catch (error) {
						return Response.json({ error: error.message })
					}
				},
			}`,
  });
  const result = await t.serve({ visitor: null });
  expect(result).toMatchObject({
    error: 'Package app capability "notAnExampleCapability" is not available.',
  });
});

test("the Dynamic Worker reports its first fetch as cold and later fetches as warm", async () => {
  const t = await setupServedPackageApp({
    appSource: `export default {
			fetch() {
				return new Response('streamed body', {
					headers: { '${packageAppDispatchTimingHeader}': 'authored' },
				});
			}
		}`,
  });
  for (const cold of [1, 0]) {
    const response = await t.fetchApp({ visitor: null });
    expect(response.status).toBe(200);
    expect(
      response.headers.get(packageAppDispatchTimingHeader)?.split(";")[0],
    ).toMatch(new RegExp(`^${cold},\\d+,\\d+,\\d+$`));
    expect(
      response.headers.get(packageAppDispatchTimingHeader)?.split(";")[3],
    ).toMatch(cold ? /^\d+,,$/ : /^,,$/);
    await expect(response.text()).resolves.toBe("streamed body");
  }
});

test("the app child reports bound storage and limiter round trips without changing their results", async ({
  onTestFinished,
}) => {
  const hour = 60 * 60 * 1000;
  const nextWindowMidpoint = (Math.floor(Date.now() / hour) + 1.5) * hour;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(nextWindowMidpoint);
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const t = await setupServedPackageApp({
    appSource: `import { kody, packageStorage } from 'kody:runtime'
			export default {
				async fetch() {
					const value = await packageStorage().get('missing')
					const result = await kody.appRateLimit({ key: 'visit', limit: 60, windowSeconds: 3600 })
					return Response.json({ value, allowed: result.allowed })
				},
			}`,
  });
  for (const lease of ["miss", "hit"]) {
    const response = await t.fetchApp({ visitor: null });
    await expect(response.json()).resolves.toEqual({
      value: null,
      allowed: true,
    });
    expect(
      response.headers.get(packageAppDispatchTimingHeader)?.split(";")[1],
    ).toMatch(new RegExp(`^\\d*,\\d+,\\d+,\\d+,\\d+,${lease}$`));
  }
});

test(
  "a signed-out visitor reaches the app rate limit, spend and publisher without declaring them",
  { timeout: 120_000 },
  async () => {
    const t = await setupServedPackageApp({ appSource });
    const first = await t.serve({ visitor: null });
    expect(first.limitError).toBeUndefined();
    expect(first.limit).toMatchObject({
      allowed: true,
      remaining: 0,
      retryAfterSeconds: null,
    });
    expect(first.publisherError).toBeUndefined();
    expect(first.publisher).toEqual({
      user_id: t.ownerId,
      username: t.username,
      email: `${t.username}@example.com`,
      display_name: expect.any(String),
      org: { slug: t.username },
      source: "publisher",
    });
    expect(first.spendError).toBeUndefined();
    expect(first.spend).toMatchObject({
      month: expect.stringMatching(/^\d{4}-\d{2}$/),
      creditsMicroUsd: expect.any(Number),
      days: expect.any(Array),
    });
    expect(String(first.meError)).toMatch(/Authenticated MCP user is required/);

    // The same app-owned window is shared across visits.
    const second = await t.serve({ visitor: null });
    expect(second.limit).toMatchObject({ allowed: false, remaining: 0 });
  },
);

test(
  "the publisher visiting their app matches appPublisherGet().user_id",
  { timeout: 120_000 },
  async () => {
    const t = await setupServedPackageApp({ appSource });
    const body = await t.serve({
      visitor: {
        userId: personIdFromStored(t.ownerId),
        username: t.username,
        role: "owner",
      },
    });
    expect(body.meError).toBeUndefined();
    expect(body.publisherError).toBeUndefined();
    const me = body.me as { user_id: string };
    const publisher = body.publisher as { user_id: string };
    expect(publisher.user_id).toBe(t.ownerId);
    expect(me.user_id).toBe(publisher.user_id);
  },
);

test(
  "declaring a host function keeps working",
  { timeout: 120_000 },
  async () => {
    const t = await setupServedPackageApp({
      appSource,
      capabilities: ["appRateLimit", "appPublisherGet", "appSpendGet"],
    });
    const body = await t.serve({ visitor: null });
    expect(body.limitError).toBeUndefined();
    expect(body.limit).toMatchObject({ allowed: true });
    expect(body.publisherError).toBeUndefined();
    expect(body.spendError).toBeUndefined();
  },
);
