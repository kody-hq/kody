/** @jsxImportSource @emotion/react */
import { Checkbox } from '../components/choice-controls.tsx'
import { Button } from '../components/button.tsx'
import { Input } from '../components/input.tsx'
import { useState } from 'react'
import { getFieldControlCss } from '#universal/styles/style-primitives.ts'
import { spacing, colors } from '#universal/styles/tokens.ts'

export function WorkbookFilterValues({
	label,
	choices,
	isChecked,
	onToggle,
	selectAllLabel = 'Select all',
	clearAllLabel = 'Clear all',
}: {
	label: string
	choices: Array<string>
	isChecked: (value: string) => boolean
	onToggle?: (values: Array<string> | undefined, checked: boolean) => void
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
			<Input
				aria-label={'Search ' + label + ' values'}
				type="search"
				css={{
					...getFieldControlCss(),
					width: '100%',
					marginBottom: spacing.xs,
				}}
				placeholder="Search values"
				value={search}
				onChange={(event) => setSearch(event.currentTarget.value)}
			/>
			{onToggle && (
				<div
					css={{ display: 'flex', gap: spacing.xs, marginBottom: spacing.xs }}
				>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						disabled={Boolean(query) && !visible.length}
						onClick={() => onToggle(query ? visible : undefined, true)}
					>
						{query ? 'Select matching' : selectAllLabel}
					</Button>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						disabled={Boolean(query) && !visible.length}
						onClick={() => onToggle(query ? visible : undefined, false)}
					>
						{query ? 'Clear matching' : clearAllLabel}
					</Button>
				</div>
			)}
			<div
				role="group"
				aria-label={label + ' values'}
				css={{
					display: 'grid',
					gap: spacing.xs,
					maxHeight: 144,
					overflow: 'auto',
				}}
			>
				{visible.map((choice) => (
					<label
						key={choice}
						css={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}
					>
						<Checkbox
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
