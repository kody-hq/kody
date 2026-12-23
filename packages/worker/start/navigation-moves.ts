// Use the same old names in Search and the reference. Both only surface
// destinations already present in this person's navigation.
export const navigationMoves: ReadonlyArray<
	readonly [string, string, ...Array<string>]
> = [
	['Overview', 'Runs & activity', 'overview'],
	['Email', 'Sidebar', 'email'],
	['Memories', 'Sidebar', 'memories'],
	['Build', 'Library', 'apps'],
	['Build', 'Runs & activity', 'jobs'],
	[
		'Build',
		'Developer tools',
		'repositories',
		'execution-contexts',
		'webhooks',
		'follows',
	],
	[
		'Credentials',
		'Connections',
		'credentials',
		'integrations',
		'secret-providers',
	],
	['Agents & data', 'Connections', 'agents', 'profiles'],
	['Agents & data', 'Library', 'skills'],
	['Activity', 'Runs & activity', 'activity', 'workflows', 'waiting'],
	[
		'Organization',
		'Workspace',
		'members',
		'teams',
		'collaborators',
		'grants',
		'settings',
		'credits',
		'billing',
		'usage',
	],
	['Public profile', 'Workspace', 'public-profile'],
]

export function navigationKeywords(id: string, description?: string) {
	const move = navigationMoves.find(([, , ...ids]) => ids.includes(id))
	return [
		description,
		move?.[0],
		move?.[0].includes('&') ? move[0].replace('&', 'and') : undefined,
		move?.[1],
		id === 'library' ? 'Build Apps Skills packages' : undefined,
	]
		.filter(Boolean)
		.join(' ')
}
