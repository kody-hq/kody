import { css } from '@tokenami/css'
import { Table } from '../components/table.tsx'
import { Button } from '../components/button.tsx'
import type { RefObject } from 'react'
import { spacing, colors } from '#universal/styles/tokens.ts'
import { renderIcon } from '../components/icon.tsx'
import { ModalDialog } from '../components/modal-dialog.tsx'

const formatNumber = new Intl.NumberFormat(undefined, {
	maximumSignificantDigits: 8,
})

export function WorkbookColumnStats({
	label,
	values,
	suggestions,
	error,
	onPrevious,
	onNext,
	onClose,
	finalFocus,
}: {
	label: string
	values: Array<{ text: string; number: number | undefined }>
	suggestions?: Array<{
		label: string
		detail: string
		apply: () => void
		actionLabel?: string
	}>
	error: string
	onPrevious?: () => void
	onNext?: () => void
	onClose: () => void
	finalFocus?: RefObject<HTMLElement | null>
}) {
	const frequencies = new Map<string, number>()
	const numbers: Array<number> = []
	let empty = 0
	for (const { text, number } of values) {
		if (text === '') {
			empty++
			continue
		}
		frequencies.set(text, (frequencies.get(text) ?? 0) + 1)
		if (number !== undefined && Number.isFinite(number)) numbers.push(number)
	}
	const sorted = [...frequencies].sort(
		([left, leftCount], [right, rightCount]) =>
			rightCount - leftCount || left.localeCompare(right),
	)
	numbers.sort((left, right) => left - right)
	const minimum = numbers[0]
	const maximum = numbers.at(-1)
	const count = numbers.length
	const numeric = minimum !== undefined && maximum !== undefined
	const summary: Array<readonly [string, number]> = [
		['Filled', values.length - empty],
		['Empty', empty],
		['Unique', frequencies.size],
		...(numeric
			? ([
					['Minimum', minimum],
					['Maximum', maximum],
					['Average', numbers.reduce((sum, value) => sum + value / count, 0)],
					[
						'Median',
						numbers[Math.floor((count - 1) / 2)]! / 2 +
							numbers[Math.floor(count / 2)]! / 2,
					],
				] as const)
			: []),
	] as const
	const binCount =
		numeric && minimum !== maximum
			? Math.min(8, Math.ceil(Math.sqrt(count)))
			: 1
	const bins = Array<number>(binCount).fill(0)
	const min = minimum ?? 0
	const max = maximum ?? min
	const extent = max / 2 - min / 2
	for (const number of numbers) {
		const fraction = extent ? (number / 2 - min / 2) / extent : 0
		const index = Math.min(binCount - 1, Math.floor(fraction * binCount))
		bins[index] = bins[index]! + 1
	}
	const maxBin = Math.max(1, ...bins)
	const peak = sorted[0]?.[1] ?? 1
	return (
		<ModalDialog
			label="Column stats"
			sidePanel
			width={380}
			onClose={onClose}
			finalFocus={finalFocus}
		>
			<header
				{...css({
					'--display': 'flex',
					'--align-items': 'center',
					'--gap': spacing.sm,
				})}
			>
				<h2
					{...css({
						'--margin': 0,
						'--margin-inline-end': 'auto',
						'--font-size': '1.125rem',
					})}
				>
					Column stats
				</h2>
				<Button
					variant="ghost"
					type="button"
					disabled={!onPrevious}
					onClick={onPrevious}
					aria-label="Previous column"
				>
					{renderIcon('chevron-left', { size: '16px' })}
				</Button>
				<strong aria-live="polite">{label}</strong>
				<Button
					variant="ghost"
					type="button"
					disabled={!onNext}
					onClick={onNext}
					aria-label="Next column"
				>
					{renderIcon('chevron-right', { size: '16px' })}
				</Button>
				<Button
					variant="ghost"
					type="button"
					onClick={onClose}
					aria-label="Close column stats"
				>
					{renderIcon('close', { size: '16px' })}
				</Button>
			</header>
			{error && (
				<p role="alert" {...css({ '--color': colors.danger })}>
					{error}
				</p>
			)}
			{suggestions && (
				<section
					aria-label="Cleanup suggestions"
					{...css({ '--margin-block': `calc(${spacing.xs} * 20 / 4)` })}
				>
					<h3
						{...css({
							'--font-size': '0.875rem',
							'--margin': `0 0 ${spacing.sm}`,
						})}
					>
						Cleanup suggestions
					</h3>
					{suggestions.length ? (
						<ul
							{...css({
								'--display': 'grid',
								'--gap': spacing.sm,
								'--list-style': 'none',
								'--padding': 0,
								'--margin': 0,
							})}
						>
							{suggestions.map(
								({ label, detail, apply, actionLabel = 'Apply' }) => (
									<li
										key={label}
										{...css({
											'--display': 'flex',
											'--gap': `calc(${spacing.xs} * 12 / 4)`,
											'--align-items': 'center',
											'--justify-content': 'space-between',
											'--border-top': `1px solid ${colors.borderSubtle}`,
											'--padding-block': spacing.sm,
										})}
									>
										<div
											{...css({
												'--min-width': '0',
												'--overflow-wrap': 'anywhere',
											})}
										>
											<div>{label}</div>
											<small {...css({ '--color': colors.textMuted })}>
												{detail}
											</small>
										</div>
										<Button
											variant="ghost"
											type="button"
											aria-label={label}
											onClick={apply}
										>
											{actionLabel}
										</Button>
									</li>
								),
							)}
						</ul>
					) : (
						<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
							No cleanup suggestions for this column.
						</p>
					)}
				</section>
			)}
			<dl
				{...css({
					'--display': 'grid',
					'--grid-template-columns': '1fr auto',
					'--gap': `${spacing.sm} ${spacing.md}`,
					'--margin-block': `calc(${spacing.xs} * 20 / 4)`,
				})}
			>
				{summary.map(([name, value]) => (
					<div key={name} {...css({ '--display': 'contents' })}>
						<dt {...css({ '--color': colors.textMuted })}>{name}</dt>
						<dd
							{...css({
								'--margin': 0,
								'--font-variant-numeric': 'tabular-nums',
							})}
						>
							{formatNumber.format(value)}
						</dd>
					</div>
				))}
			</dl>
			{numeric && (
				<section
					aria-label="Number distribution"
					{...css({ '--margin-bottom': `calc(${spacing.xs} * 20 / 4)` })}
				>
					<h3 {...css({ '--font-size': '0.875rem' })}>Number distribution</h3>
					<div
						{...css({
							'--display': 'flex',
							'--align-items': 'end',
							'--gap': spacing.xs,
							'--height': '72px',
						})}
						aria-hidden="true"
					>
						{bins.map((bin, index) => (
							<div
								key={index}
								{...css({
									'--flex': '1',
									'--height': (bin / maxBin) * 100 + '%',
									'--background': colors.primary,
								})}
							/>
						))}
					</div>
					<ul
						{...css({
							'--padding': 0,
							'--margin': `calc(${spacing.xs} * 6 / 4) 0 0`,
							'--display': 'flex',
							'--justify-content': 'space-between',
							'--list-style': 'none',
							'--font-size': '0.75rem',
							'--color': colors.textMuted,
						})}
					>
						<li>{formatNumber.format(min)}</li>
						{min !== max && <li>{formatNumber.format(max)}</li>}
					</ul>
				</section>
			)}
			{sorted.length > 0 && (
				<Table
					{...css({
						'--width': '100%',
						'--table-layout': 'fixed',
						'--border-collapse': 'collapse',
						'--text-align': 'start',
						'--font-size': '0.875rem',
					})}
				>
					<caption
						{...css({
							'--text-align': 'start',
							'--font-weight': 650,
							'--margin-bottom': spacing.sm,
						})}
					>
						Value frequency
					</caption>
					<thead>
						<tr>
							<th scope="col" {...css({ '--text-align': 'start' })}>
								Value
							</th>
							<th
								scope="col"
								{...css({ '--text-align': 'end', '--width': '64px' })}
							>
								Count
							</th>
						</tr>
					</thead>
					<tbody>
						{sorted.map(([text, frequency]) => (
							<tr
								key={text}
								{...css({ '--border-top': `1px solid ${colors.borderSubtle}` })}
							>
								<td
									{...css({
										'--padding-block': `calc(${spacing.xs} * 6 / 4)`,
										'--overflow-wrap': 'anywhere',
									})}
								>
									{text}
									<div
										aria-hidden="true"
										{...css({
											'--width': (frequency / peak) * 100 + '%',
											'--height': '2px',
											'--background': colors.primary,
											'--opacity': 0.45,
										})}
									/>
								</td>
								<td
									{...css({
										'--text-align': 'end',
										'--font-variant-numeric': 'tabular-nums',
									})}
								>
									{frequency}
								</td>
							</tr>
						))}
					</tbody>
				</Table>
			)}
		</ModalDialog>
	)
}
