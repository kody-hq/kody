import {
	forAudienceHref,
	type ForAudienceSlug,
} from '#universal/for-audiences.ts'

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
	/** Short request shown to the reader and copied with the starter links. */
	prompt: string
	onboardingHref?: string
	requirements: string
	testCase: string
}

export type Solution = { lead: string; ledger: Ledger; close: Close }

export function solutionStarterPrompt(props: Close, slug: ForAudienceSlug) {
	return `${props.prompt} Follow https://kody.codes/docs/agent-wiki-solutions.md and the starter details at https://kody.codes${forAudienceHref(slug)}.md`
}
