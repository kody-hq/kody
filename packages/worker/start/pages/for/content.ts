type ForLedgerRow = {
	/** The product, or a category when no single product fits. */
	name: string
	/** Published price or billing terms, including the plan and unit when applicable. */
	price?: string
	/** What people buy it for. */
	job: string
	/** What they get instead. */
	instead: string
}

type Ledger = {
	rows: ReadonlyArray<ForLedgerRow>
	keep: ReadonlyArray<string>
	/** One sentence on what the kept services still do. */
	keepNote: string
	sources: ReadonlyArray<{ label: string; href: string }>
}

type Close = {
	title: string
	/** How the first request grows into software for the rest of the job. */
	growth: string
	/** Short request shown to the reader and copied with the full instructions. */
	prompt: string
	onboardingHref?: string
	requirements: string
	testCase: string
}

export type Solution = { lead: string; ledger: Ledger; close: Close }

export function promptInstructions(props: Close) {
	const connect = props.onboardingHref
		? `If Kody isn’t connected, help me get started at https://kody.codes${props.onboardingHref} and read https://kody.codes/auth.md for connection instructions.`
		: 'If Kody isn’t connected, read https://kody.codes/auth.md and help me connect it.'
	return [
		`Build this as reusable software with Kody. ${connect} Check what Kody already provides and reuse what fits.`,
		props.requirements,
		'Ask me only for missing decisions and inputs that affect this first version. Confirm which data you can use. Use the least access needed and never ask me to paste secrets into chat. If a connection is missing, use clearly labeled sample data and tell me what remains unconnected.',
		'Build a private working version first. Keep live records unchanged, schedules off and outgoing messages in preview until I approve the exact actions, recipients and timing.',
		props.testCase,
		'Show me the result, what you tested and what still needs my input. Explain how to run it again, change a rule in plain English and turn it off.',
	]
}
