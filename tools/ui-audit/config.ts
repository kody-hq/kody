/** Every UI audit threshold and selector lives here. */
export const auditConfig = {
	/** Overlap smaller than this in either axis is ignored (px). */
	overlapTolerancePx: 1,
	/** Stacked siblings in a card closer than this are flagged (px). */
	zeroGapPx: 1,
	/** How deep under a card the zero-gap check looks for sibling groups. */
	zeroGapDepth: 4,
	/** Overflow smaller than this is ignored (px). */
	overflowTolerancePx: 1,
	/** Focusable controls smaller than this in either axis are flagged (px). */
	minTargetPx: 24,
	/** Pages taller than this many viewports with no search or paging are flagged. */
	tallPageViewports: 6,
	/** Lists with at least this many visible rows and no search or paging are flagged. */
	maxListRows: 30,
	/** Single text runs longer than this (characters) are flagged as unbounded. */
	maxTextChars: 400,
	/** Cap per check per capture so one broken page cannot flood the report. */
	maxFindingsPerCheck: 150,
	/** Crops written per capture; extra findings link the full screenshot. */
	maxCropsPerCapture: 80,
	cropPaddingPx: 12,
	maxScreenshotHeightPx: 16000,
	cardSelector:
		'[data-account-section], section, article, dialog, [role=dialog], [role=region], fieldset',
	/** Siblings that are meant to sit flush. */
	joinedSelector:
		'tr, thead, tbody, tfoot, table, li, dd, [role=row], [role=rowgroup], [role=listitem], [role=group], [role=tablist], [data-joined]',
	interactiveSelector:
		'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=tab], [role=switch], [role=checkbox], [role=menuitem], [role=option], [tabindex]:not([tabindex="-1"])',
	rawButtonSelector:
		'button, [role=button]:not(a), input[type=button], input[type=submit]',
	/** Shared primitives that render their own buttons on purpose. */
	rawButtonAllowlist:
		'[data-button], [role=tab], [role=tablist], [role=menu], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=listbox], [role=option], [role=combobox], [role=switch], [aria-haspopup], dialog button[aria-label^="Close"], [role=dialog] button[aria-label^="Close"], summary, button[popovertarget], [data-testid="landing-hero-video-play"]',
	searchSelector:
		'input[type=search], [role=searchbox], input[placeholder*="search" i], input[aria-label*="search" i], input[name*="search" i], input[placeholder*="filter" i]',
	pagingSelector:
		'[data-pagination], nav[aria-label*="pagination" i], [aria-label*="next page" i]',
	pagingTextPattern: '^(load more|show more|show all|next|previous|view all)',
	listSelector:
		'ul, ol, tbody, [role=list], [role=listbox], [role=grid], [role=table], [role=feed]',
} as const

export type AuditConfig = typeof auditConfig

export const auditChecks = [
	'overlap',
	'zero-gap',
	'horizontal-overflow',
	'clipped-text',
	'raw-button',
	'unbounded',
	'small-target',
] as const

export type AuditCheck = (typeof auditChecks)[number]
