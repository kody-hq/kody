/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import {
	getGhostButtonCss,
	inputCss,
} from '#universal/styles/style-primitives.ts'
import { colors } from '#universal/styles/tokens.ts'

export function WorkbookFilterValues({
	label,
	choices,
	isChecked,
	onToggle,
	selectAllLabel = 'Select all',
	clearAllLabel = 'Clear all',
}: {
	label: string
	choices: string[]
	isChecked: (value: string) => boolean
	onToggle?: (values: string[] | undefined, checked: boolean) => void
	selectAllLabel?: string
	clearAllLabel?: string
}) {
	const [search, setSearch] = useState('')
	const query = search.trim().toLocaleLowerCase()
	const visible = query
		? choices.filter((choice) =>
				(choice || '(Blank)').toLocaleLowerCase().includes(query),
			)
		: choices

	return (
		<>
			<input
				aria-label={'Search ' + label + ' values'}
				type="search"
				css={{ ...inputCss, width: '100%', marginBottom: 4 }}
				placeholder="Search values"
				value={search}
				onChange={(event) => setSearch(event.currentTarget.value)}
			/>
			{onToggle && (
				<div css={{ display: 'flex', gap: 4, marginBottom: 4 }}>
					<button
						type="button"
						css={getGhostButtonCss({ size: 'sm' })}
						disabled={Boolean(query) && !visible.length}
						onClick={() => onToggle(query ? visible : undefined, true)}
					>
						{query ? 'Select matching' : selectAllLabel}
					</button>
					<button
						type="button"
						css={getGhostButtonCss({ size: 'sm' })}
						disabled={Boolean(query) && !visible.length}
						onClick={() => onToggle(query ? visible : undefined, false)}
					>
						{query ? 'Clear matching' : clearAllLabel}
					</button>
				</div>
			)}
			<div
				role="group"
				aria-label={label + ' values'}
				css={{ display: 'grid', gap: 4, maxHeight: 144, overflow: 'auto' }}
			>
				{visible.map((choice) => (
					<label
						key={choice}
						css={{ display: 'flex', alignItems: 'center', gap: 8 }}
					>
						<input
							type="checkbox"
							css={{ accentColor: colors.primary }}
							checked={isChecked(choice)}
							disabled={!onToggle}
							onChange={(event) =>
								onToggle?.([choice], event.currentTarget.checked)
							}
						/>
						{choice || '(Blank)'}
					</label>
				))}
				{visible.length === 0 && (
					<span role="status" css={{ color: colors.textMuted }}>
						{query ? 'No matching values' : 'No values'}
					</span>
				)}
			</div>
		</>
	)
}
