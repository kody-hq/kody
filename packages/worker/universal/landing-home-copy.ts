export const landingPrimitivesIntroLead =
	'Kody gives your agents a shared set of primitives.'
export const landingPrimitivesMoreLead = 'Want the full picture?'
export const landingPrimitivesMoreLink = 'What is Kody?'

export const landingHomePrimitives = [
	{
		id: 'memory',
		word: 'memory',
		body: 'Facts without a better home, like project nicknames or team context, that your connected agents can retrieve.',
	},
	{
		id: 'packages',
		word: 'packages',
		body: 'Reusable code with typed inputs and documented defaults. Keep how a task gets done in the package, ready for any connected agent to run.',
	},
	{
		id: 'triggers',
		word: 'triggers',
		body: 'Subscriptions, emails, webhooks, and schedules that wake packages you own, with no chat left open.',
	},
	{
		id: 'integrations',
		word: 'credentials',
		body: 'API keys, OAuth connections, and MCP servers your agents use but never see.',
	},
	{
		id: 'apps',
		word: 'apps',
		body: 'A hosted page a package serves, so the work is something you open instead of another turn in chat.',
	},
] as const

export type LandingHomePrimitive = (typeof landingHomePrimitives)[number]
