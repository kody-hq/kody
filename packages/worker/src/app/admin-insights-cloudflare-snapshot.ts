import type { AdminCloudflareBill } from '#universal/loader-data.ts'

// Refresh server-side with cloudflareApiToken (Billing Read). The separate
// cloudflareApiTokenKodyAccount credential returns 403 on billable-usage.
// GET /accounts/{id}/billable-usage for both windows, using actual USD after
// included quantities. Get the closed invoice from /accounts/{id}/billing/history.
// Allocate the API amounts using GraphQL shares by script, DO class and KV
// namespace from the four datasets below. Split kody-production CPU and
// requests using the seven-day Workers Observability mix. Keep unknowns in
// Unattributed. Replace this snapshot together and run the reconciliation tests.
// Only generatedAt and periods belong in the authorized dashboard payload.
type Snapshot = AdminCloudflareBill & {
	account: { name: string; id: string; plan: string }
	sources: Array<string>
	kodyProductionCpuMix7d: Record<string, number>
}
export const cloudflareSnapshot: Snapshot = {
	generatedAt: '2026-12-16T21:10:00Z',
	account: {
		name: 'Kody',
		id: 'a99ee2e72728dd52902ef288b7b1447d',
		plan: 'Workers Paid ($5/mo) plus R2 Paid, Observability, SSL for SaaS Basic, Images/Stream Basic (all $0 base)',
	},
	sources: [
		'Cloudflare Billable Usage API GET /accounts/{id}/billable-usage (Billing Read)',
		'Cloudflare billing history GET /accounts/{id}/billing/history',
		'GraphQL Analytics: workersInvocationsAdaptive, durableObjectsPeriodicGroups, durableObjectsInvocationsAdaptiveGroups, kvOperationsAdaptiveGroups',
		'Workers Observability telemetry query (kody-production, Dec 9 to Dec 16, 2026) for the traffic mix',
	],
	periods: {
		lastFull: {
			label: 'Nov 6 to Dec 5, 2026',
			invoice: { receipt: 'IN-92994969', issued: '2026-12-06', usd: 404.44 },
			usageApiUsd: 421.07,
			reconciliationUsd: -16.63,
			reconciliationNote:
				'Invoice total minus summed usage-API line items. Invoice line items are not exposed by the API; this slice holds the $5 Workers Paid fee plus whatever credits, unbilled beta items or rounding the invoice applied.',
			areas: [
				{ area: 'Package execution', usd: 234.6214 },
				{ area: 'Git repos and package source', usd: 51.4634 },
				{ area: 'MCP connections', usd: 38.9209 },
				{ area: 'Execution contexts (self-hosted runners)', usd: 25.1967 },
				{ area: 'Unattributed', usd: 19.6431 },
				{ area: 'Metering and billing', usd: 12.3689 },
				{ area: 'Observability (logs and traces)', usd: 12 },
				{ area: 'Jobs and queues', usd: 6.418 },
				{ area: 'API, CLI and desktop clients', usd: 5.6 },
				{ area: 'Website: anonymous visitors and crawlers', usd: 5.2878 },
				{ area: 'Auth and OAuth', usd: 2.5681 },
				{ area: 'Status and monitoring', usd: 2.1168 },
				{ area: 'Search and AI', usd: 1.078 },
				{ area: 'Preview, release and CI environments', usd: 0.924 },
				{ area: 'Signed-in web app', usd: 0.805 },
				{ area: 'Integrations (inbound webhooks)', usd: 0.7903 },
				{ area: 'Email', usd: 0.7304 },
				{ area: 'Kody Exchange', usd: 0.3816 },
				{ area: 'Apps, files and realtime', usd: 0.1226 },
				{ area: 'Docs and web helpers', usd: 0.0362 },
			],
			lines: [
				{
					lineItem: 'Workers: Dynamic Workers (First 1,000 are included)',
					usd: 143.586,
					method: 'Direct: Dynamic Workers run package code',
					areas: { 'Package execution': 143.586 },
				},
				{
					lineItem:
						'Durable Objects: Durable Objects Compute Duration (GB*S, First 400,000 GB*S is included)',
					usd: 75,
					method: 'Active time share by Durable Object class',
					areas: {
						'Git repos and package source': 34.0294,
						'MCP connections': 29.1093,
						'Execution contexts (self-hosted runners)': 5.2494,
						'Jobs and queues': 2.8873,
						'Package execution': 1.2188,
						'Metering and billing': 1.0583,
						'Status and monitoring': 0.8537,
						'Preview, release and CI environments': 0.3733,
						'Kody Exchange': 0.0861,
						'Apps, files and realtime': 0.0746,
						Email: 0.0371,
						'Auth and OAuth': 0.0227,
					},
				},
				{
					lineItem:
						'Durable Objects: Durable Objects Storage Rows Read (First 25B included)',
					usd: 62.661,
					method: 'Rows read share by Durable Object class',
					areas: {
						'Package execution': 44.0256,
						'Execution contexts (self-hosted runners)': 16.5014,
						'Metering and billing': 1.4611,
						'Status and monitoring': 0.3708,
						'MCP connections': 0.2339,
						Email: 0.0397,
						'Git repos and package source': 0.0127,
						'Preview, release and CI environments': 0.0122,
					},
				},
				{
					lineItem:
						'Durable Objects: Durable Objects Storage Rows Written (First 50M included)',
					usd: 43,
					method: 'Rows written share by Durable Object class',
					areas: {
						'Package execution': 22.1119,
						'Metering and billing': 8.3003,
						'MCP connections': 7.196,
						'Execution contexts (self-hosted runners)': 3.079,
						'Git repos and package source': 1.1098,
						'Status and monitoring': 0.8607,
						'Jobs and queues': 0.1289,
						'Preview, release and CI environments': 0.1107,
						Email: 0.0909,
						'Apps, files and realtime': 0.0079,
					},
				},
				{
					lineItem: 'Workers: Workers CPU ms (first 30M are included)',
					usd: 19.26,
					method:
						'CPU time share by Worker script; kody-production split by 7-day traffic mix',
					areas: {
						'API, CLI and desktop clients': 5.1764,
						'Website: anonymous visitors and crawlers': 5.1077,
						'Jobs and queues': 2.4036,
						Unattributed: 1.911,
						'MCP connections': 1.4521,
						'Package execution': 1.3935,
						'Signed-in web app': 0.767,
						'Integrations (inbound webhooks)': 0.7622,
						'Git repos and package source': 0.0963,
						'Kody Exchange': 0.0947,
						'Preview, release and CI environments': 0.0544,
						'Metering and billing': 0.0199,
						'Docs and web helpers': 0.0137,
					},
				},
				{
					lineItem: 'Artifacts: Artifacts Operations — 10,000 included',
					usd: 16.1079,
					method: 'Direct: Artifacts holds package git repos',
					areas: { 'Git repos and package source': 16.1079 },
				},
				{
					lineItem: 'Workers KV: KV Delete Operations (First 1M is included)',
					usd: 15,
					method: 'KV delete share by namespace',
					areas: {
						'Package execution': 14.9697,
						Unattributed: 0.0199,
						'Preview, release and CI environments': 0.0104,
					},
				},
				{
					lineItem: 'Workers: Observability - Logs (First 20M included)',
					usd: 12,
					method: 'Direct',
					areas: { 'Observability (logs and traces)': 12 },
				},
				{
					lineItem:
						'Durable Objects: Durable Objects SQL Storage (First 5 GB-month included)',
					usd: 9.2,
					method: 'No per-class storage metric',
					areas: { Unattributed: 9.2 },
				},
				{
					lineItem: 'Workers KV: KV Storage (GB, First GB is included)',
					usd: 8,
					method: 'No per-namespace storage metric',
					areas: { Unattributed: 8 },
				},
				{
					lineItem: 'Workers KV: KV Write Operations (First 1M is included)',
					usd: 5,
					method: 'KV write share by namespace',
					areas: {
						'Package execution': 3.1336,
						'Auth and OAuth': 1.1899,
						Unattributed: 0.3512,
						'Preview, release and CI environments': 0.2607,
						'Kody Exchange': 0.0645,
					},
				},
				{
					lineItem:
						'Durable Objects: Durable Objects Compute Requests (First 1M is included)',
					usd: 4.65,
					method: 'Request share by Durable Object class',
					areas: {
						'Package execution': 1.6323,
						'Metering and billing': 1.5143,
						'MCP connections': 0.8578,
						'Execution contexts (self-hosted runners)': 0.3667,
						'Git repos and package source': 0.0931,
						'Jobs and queues': 0.0722,
						'Apps, files and realtime': 0.037,
						Email: 0.0291,
						'Status and monitoring': 0.0217,
						'Preview, release and CI environments': 0.0208,
					},
				},
				{
					lineItem: 'Workers KV: KV Read Operations (First 10M is included)',
					usd: 4,
					method: 'KV read share by namespace',
					areas: {
						'Package execution': 2.4563,
						'Auth and OAuth': 1.3501,
						'Kody Exchange': 0.101,
						Unattributed: 0.0613,
						'Preview, release and CI environments': 0.0314,
					},
				},
				{
					lineItem:
						'Workers: Workers Standard Requests (first 10M are included)',
					usd: 1.2,
					method:
						'Request share by Worker script; kody-production split by 7-day traffic mix',
					areas: {
						'API, CLI and desktop clients': 0.4236,
						'Website: anonymous visitors and crawlers': 0.1801,
						'Jobs and queues': 0.1259,
						Unattributed: 0.0997,
						'Package execution': 0.0937,
						'MCP connections': 0.0717,
						'Preview, release and CI environments': 0.0502,
						'Signed-in web app': 0.038,
						'Kody Exchange': 0.0315,
						'Integrations (inbound webhooks)': 0.0281,
						'Docs and web helpers': 0.0225,
						'Metering and billing': 0.0149,
						'Git repos and package source': 0.0141,
						'Status and monitoring': 0.0057,
					},
				},
				{
					lineItem: 'Workers AI: Regular Twitch Neurons (RTN)',
					usd: 1.078,
					method: 'Direct',
					areas: { 'Search and AI': 1.078 },
				},
				{
					lineItem: 'Queues: Queues - Standard operations (First 1M included)',
					usd: 0.8,
					method: 'Direct',
					areas: { 'Jobs and queues': 0.8 },
				},
				{
					lineItem:
						'Email: Email Service - Emails Sent (First 3,000 emails included)',
					usd: 0.5302,
					method: 'Direct',
					areas: { Email: 0.5302 },
				},
			],
		},
		current: {
			label: 'Dec 6 to Dec 15, 2026 (in progress, not invoiced)',
			usageApiUsd: 173.47,
			planFeeUsd: 5,
			areas: [
				{ area: 'Package execution', usd: 60.5275 },
				{ area: 'Git repos and package source', usd: 50.2717 },
				{ area: 'MCP connections', usd: 16.1616 },
				{ area: 'Execution contexts (self-hosted runners)', usd: 13.7239 },
				{ area: 'Unattributed', usd: 9.5902 },
				{ area: 'Observability (logs and traces)', usd: 7.3 },
				{ area: 'Metering and billing', usd: 4.7211 },
				{ area: 'Jobs and queues', usd: 3.7324 },
				{ area: 'Preview, release and CI environments', usd: 1.9374 },
				{ area: 'API, CLI and desktop clients', usd: 1.7492 },
				{ area: 'Website: anonymous visitors and crawlers', usd: 1.6881 },
				{ area: 'Status and monitoring', usd: 0.8361 },
				{ area: 'Apps, files and realtime', usd: 0.4353 },
				{ area: 'Signed-in web app', usd: 0.2535 },
				{ area: 'Integrations (inbound webhooks)', usd: 0.2519 },
				{ area: 'Auth and OAuth', usd: 0.1912 },
				{ area: 'Email', usd: 0.0694 },
				{ area: 'Kody Exchange', usd: 0.0235 },
				{ area: 'Docs and web helpers', usd: 0.0072 },
			],
			lines: [
				{
					lineItem:
						'Durable Objects: Durable Objects Compute Duration (GB*S, First 400,000 GB*S is included)',
					usd: 50,
					method: 'Active time share by Durable Object class',
					areas: {
						'Git repos and package source': 23.6093,
						'MCP connections': 13.478,
						'Execution contexts (self-hosted runners)': 7.4626,
						'Jobs and queues': 2.0586,
						'Preview, release and CI environments': 1.2833,
						'Package execution': 0.8279,
						'Metering and billing': 0.5481,
						'Status and monitoring': 0.5452,
						'Apps, files and realtime': 0.1618,
						Email: 0.0164,
						'Kody Exchange': 0.0059,
					},
				},
				{
					lineItem: 'Workers: Dynamic Workers (First 1,000 are included)',
					usd: 32.872,
					method: 'Direct: Dynamic Workers run package code',
					areas: { 'Package execution': 32.872 },
				},
				{
					lineItem:
						'Durable Objects: Durable Objects Storage Rows Written (First 50M included)',
					usd: 32,
					method: 'Rows written share by Durable Object class',
					areas: {
						'Package execution': 19.4277,
						'Execution contexts (self-hosted runners)': 5.6404,
						'Metering and billing': 3.3277,
						'MCP connections': 1.9725,
						'Git repos and package source': 0.9476,
						'Status and monitoring': 0.2831,
						'Preview, release and CI environments': 0.2619,
						'Jobs and queues': 0.0642,
						Email: 0.0381,
						'Apps, files and realtime': 0.0354,
					},
				},
				{
					lineItem: 'Artifacts: Artifacts Operations — 10,000 included',
					usd: 25.5992,
					method: 'Direct: Artifacts holds package git repos',
					areas: { 'Git repos and package source': 25.5992 },
				},
				{
					lineItem: 'Workers: Workers CPU ms (first 30M are included)',
					usd: 6.7,
					method:
						'CPU time share by Worker script; kody-production split by 7-day traffic mix',
					areas: {
						'API, CLI and desktop clients': 1.7492,
						'Website: anonymous visitors and crawlers': 1.6881,
						'Jobs and queues': 0.8002,
						Unattributed: 0.6862,
						'Package execution': 0.6258,
						'MCP connections': 0.4799,
						'Signed-in web app': 0.2535,
						'Integrations (inbound webhooks)': 0.2519,
						'Preview, release and CI environments': 0.0741,
						'Git repos and package source': 0.0318,
						'Apps, files and realtime': 0.0284,
						'Kody Exchange': 0.0137,
						'Docs and web helpers': 0.0072,
						'Metering and billing': 0.0066,
					},
				},
				{
					lineItem: 'Workers KV: KV Storage (GB, First GB is included)',
					usd: 6.5,
					method: 'No per-namespace storage metric',
					areas: { Unattributed: 6.5 },
				},
				{
					lineItem: 'Observability: Observability Ingestion',
					usd: 6.5,
					method: 'Direct',
					areas: { 'Observability (logs and traces)': 6.5 },
				},
				{
					lineItem: 'Workers KV: KV Delete Operations (First 1M is included)',
					usd: 5,
					method: 'KV delete share by namespace',
					areas: {
						'Package execution': 4.9359,
						'Preview, release and CI environments': 0.0641,
					},
				},
				{
					lineItem:
						'Durable Objects: Durable Objects Compute Requests (First 1M is included)',
					usd: 3.3,
					method: 'Request share by Durable Object class',
					areas: {
						'Package execution': 1.2429,
						'Metering and billing': 0.8387,
						'Execution contexts (self-hosted runners)': 0.6208,
						'MCP connections': 0.2312,
						'Apps, files and realtime': 0.2098,
						'Git repos and package source': 0.0838,
						'Preview, release and CI environments': 0.0436,
						Email: 0.0138,
						'Jobs and queues': 0.0094,
						'Status and monitoring': 0.0053,
					},
				},
				{
					lineItem:
						'Durable Objects: Durable Objects SQL Storage (First 5 GB-month included)',
					usd: 2.4,
					method: 'No per-class storage metric',
					areas: { Unattributed: 2.4 },
				},
				{
					lineItem: 'Workers KV: KV Read Operations (First 10M is included)',
					usd: 1,
					method: 'KV read share by namespace',
					areas: {
						'Package execution': 0.5953,
						'Preview, release and CI environments': 0.2105,
						'Auth and OAuth': 0.187,
					},
				},
				{
					lineItem: 'Queues: Queues - Standard operations (First 1M included)',
					usd: 0.8,
					method: 'Direct',
					areas: { 'Jobs and queues': 0.8 },
				},
				{
					lineItem: 'Observability: Observability Storage',
					usd: 0.8,
					method: 'Direct',
					areas: { 'Observability (logs and traces)': 0.8 },
				},
			],
		},
	},
	kodyProductionCpuMix7d: {
		'Website: anonymous visitors and crawlers': 0.2973,
		'API, CLI and desktop clients': 0.2946,
		'Jobs and queues': 0.1386,
		'MCP connections': 0.0845,
		'Signed-in web app': 0.0446,
		'Integrations (inbound webhooks)': 0.0444,
		'Git repos and package source': 0.0056,
		'Metering and billing': 0.0012,
		Email: 0.0002,
		'Unattributed (internal RPC)': 0.0889,
	},
}
