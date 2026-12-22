const color = 'var(--color_text)'
const surface = 'var(--color_surface)'
const primary = 'var(--color_primary)'
const padding = 'var(--spacing_sm)'

export const cases = [
	[
		'01',
		'color',
		'{ color: colors.text }',
		'{ color: colors.txet }',
		`{ '--color': '${color}' }`,
		"{ '--color': 'var(--color_txet)' }",
	],
	[
		'02',
		'background-color',
		'{ backgroundColor: colors.surface }',
		'{ backgroundColor: colors.surfaceElevated }',
		`{ '--background-color': '${surface}' }`,
		"{ '--background-color': 'var(--color_surfaceElevated)' }",
	],
	[
		'03',
		'padding-top',
		'{ [mq.tablet]: { padding: spacing.md } }',
		'{ [mq.tabelt]: { padding: spacing.md } }',
		"{ '--tablet_padding': 'var(--spacing_md)' }",
		"{ '--tabelt_padding': 'var(--spacing_md)' }",
	],
	[
		'04',
		'color',
		"{ '&:hover': { color: colors.primary } }",
		"{ '&:hvoer': { color: colors.primary } }",
		`{ '--hover_color': '${primary}' }`,
		`{ '--hvoer_color': '${primary}' }`,
	],
	[
		'05',
		'display',
		"{ display: 'flex' }",
		'{ display: true }',
		"{ '--display': 'flex' }",
		"{ '--display': true }",
	],
	[
		'06',
		'padding-top',
		'{ padding: spacing.sm }',
		"{ padding: '0.5rem' }",
		`{ '--padding': '${padding}' }`,
		"{ '--padding': '0.5rem' }",
	],
	[
		'07',
		'color',
		"tone({ tone: 'accent' })",
		"tone({ toen: 'accent' })",
		"tone({ tone: 'accent' })",
		"tone({ toen: 'accent' })",
	],
	[
		'08',
		'color',
		"tone({ tone: 'accent' })",
		"tone({ tone: 'subtle' })",
		"tone({ tone: 'accent' })",
		"tone({ tone: 'subtle' })",
	],
	[
		'09',
		'background-color',
		'{ backgroundColor: colors.surface }',
		'{ backgrounColor: colors.surface }',
		`{ '--background-color': '${surface}' }`,
		`{ '--backgroun-color': '${surface}' }`,
	],
	[
		'10',
		'margin-top',
		"{ margin: '8px' }",
		"{ margin: '8p' }",
		"{ '--margin': '8px' }",
		"{ '--margin': '8p' }",
	],
]
