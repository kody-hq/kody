/**
 * Provider-hosted tools with a tested browser sign-in. These live separately
 * from operator-published OAuth apps, which grant direct API access.
 */
export const hostedMcpPresets = {
	atlassian: {
		name: 'atlassian',
		label: 'Jira and Confluence',
		url: 'https://mcp.atlassian.com/v2/mcp',
		description: 'Choose the site and select just the Read tools you need.',
	},
	clickup: {
		name: 'clickup',
		label: 'ClickUp',
		url: 'https://mcp.clickup.com/mcp',
		description:
			'Choose a workspace. These tools can change tasks and other workspace data.',
	},
	datadog: {
		name: 'datadog',
		label: 'Datadog US1',
		url: 'https://mcp.datadoghq.com/v1/mcp',
		description:
			'For US1 only. Choose Limited access for lookups and check for zero writes.',
	},
	digitalocean: {
		name: 'digitalocean',
		label: 'DigitalOcean',
		url: 'https://mcp.digitalocean.com/mcp',
		description:
			'Select Custom permissions and app:read to list apps. Full access can incur charges.',
	},
	miro: {
		name: 'miro',
		label: 'Miro',
		url: 'https://mcp.miro.com/',
		description:
			'Check the team. Access includes reading your profile and editing boards.',
	},
	monday: {
		name: 'mondaycom',
		label: 'monday.com',
		url: 'https://mcp.monday.com/mcp',
		description:
			'These tools inherit your access, including changes to boards and documents.',
	},
	rescuetime: {
		name: 'rescuetime',
		label: 'RescueTime',
		url: 'https://www.rescuetime.com/mcp',
		description:
			'Check access to activity details and team reports. Some tools can start and stop timers.',
	},
	tally: {
		name: 'tally',
		label: 'Tally',
		url: 'https://api.tally.so/mcp',
		description:
			'Tally may flag Kody as unverified. Access includes reading responses, publishing forms and deleting data.',
	},
	trello: {
		name: 'trello',
		label: 'Trello',
		url: 'https://mcp.trello.com/v1',
		description: 'For board lookups, keep Read on and turn off Write.',
	},
	wix: {
		name: 'wix',
		label: 'Wix',
		url: 'https://mcp.wix.com/mcp',
		description:
			'Wix may flag Kody as unverified. Even a lookup asks to edit and publish sites.',
	},
} as const

export type HostedMcpPreset =
	(typeof hostedMcpPresets)[keyof typeof hostedMcpPresets]

/** A name or a matching host alone must never identify a custom destination as official. */
export function resolveHostedMcpSetup(
	prefill: { name: string; url: string },
	servers: ReadonlyArray<{ id: string; name: string; url: string }>,
) {
	const preset = Object.values(hostedMcpPresets).find(
		(item) => item.name === prefill.name && item.url === prefill.url,
	)
	if (!preset) return undefined
	const existing = servers.find((item) => item.url === preset.url)
	return {
		preset,
		existingId: existing?.id ?? null,
		nameTaken: !existing && servers.some((item) => item.name === preset.name),
	}
}
