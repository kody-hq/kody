import { css } from '@tokenami/css'
import { useState } from 'react'
import type { ClientVersionReport } from '#worker/usage/admin-client-version-data.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import {
	AccountManagementPanel,
	AccountManagementShell,
	AdminPageHeader,
} from './account-management-components.tsx'
import { TextLink } from '../components/text-link.tsx'
import { Table } from '../components/table.tsx'
import { Select } from '../components/input.tsx'

const formatPercent = (value: number | null) =>
	value === null ? 'Not available' : `${value.toFixed(1)}%`
const clientLabels = { cli: 'CLI', desktop: 'Desktop' }
const left = 58
const top = 20
const width = 582
const height = 220
const x = (days: number) => left + (days / 180) * width
const y = (percent: number) => top + ((100 - percent) / 100) * height

export function AdminClientVersionsPage({
	data,
}: {
	data: ClientVersionReport
}) {
	const currentHref = useMatchedPageScope().pageLocation.href
	const [mode, setMode] = useState<'installs' | 'users'>('installs')
	const [days, setDays] = useState(30)
	const series = data.series.find((entry) => entry.mode === mode)?.clients ?? []
	return (
		<AccountManagementShell
			layout="dashboard"
			currentHref={currentHref}
			maxWidth="min(100%, 92rem)"
		>
			<AdminPageHeader
				title="Client version age"
				description={`How many Kody CLI and desktop ${mode} seen in the last ${data.activeDays} days are using a build older than N days?`}
				currentHref={currentHref}
			/>
			<AccountManagementPanel title="Percentage on older builds">
				<div
					{...css({
						'--display': 'flex',
						'--flex-wrap': 'wrap',
						'--gap': spacing.md,
					})}
				>
					<label>
						Count{' '}
						<Select
							value={mode}
							onChange={(event) =>
								setMode(
									event.currentTarget.value === 'users' ? 'users' : 'installs',
								)
							}
						>
							<option value="installs">Installs</option>
							<option value="users">Distinct users</option>
						</Select>
					</label>
					<label>
						Older than {days} days{' '}
						<input
							type="range"
							min={0}
							max={180}
							value={days}
							onChange={(event) => setDays(event.currentTarget.valueAsNumber)}
						/>
					</label>
				</div>
				<svg
					viewBox="0 0 660 290"
					role="img"
					aria-label="Percentage on older builds by minimum age, from 0 to 180 days. CLI is solid; desktop is dashed."
					{...css({
						'--display': 'block',
						'--width': '100%',
						'--max-width': '800px',
					})}
				>
					{[0, 25, 50, 75, 100].map((percent) => (
						<g key={percent}>
							<line
								x1={left}
								x2={left + width}
								y1={y(percent)}
								y2={y(percent)}
								stroke={colors.border}
							/>
							<text
								x={left - 6}
								y={y(percent) + 4}
								textAnchor="end"
								fill={colors.textMuted}
								fontSize="13"
							>
								{percent}%
							</text>
						</g>
					))}
					{[0, 30, 60, 90, 120, 150, 180].map((day) => (
						<text
							key={day}
							x={x(day)}
							y={top + height + 21}
							textAnchor="middle"
							fill={colors.textMuted}
							fontSize="13"
						>
							{day}
						</text>
					))}
					<text
						x={left + width / 2}
						y={top + height + 44}
						textAnchor="middle"
						fill={colors.textMuted}
						fontSize="13"
					>
						Build age threshold (days)
					</text>
					<line
						x1={x(days)}
						x2={x(days)}
						y1={top}
						y2={top + height}
						stroke={colors.textMuted}
						strokeDasharray="2 4"
					/>
					{series.map(
						(client) =>
							client.known > 0 && (
								<polyline
									key={client.client}
									fill="none"
									stroke={
										client.client === 'cli' ? colors.text : colors.textMuted
									}
									strokeWidth="3"
									strokeDasharray={
										client.client === 'desktop' ? '6 5' : undefined
									}
									points={client.points
										.map((point) => `${x(point.days)},${y(point.percent ?? 0)}`)
										.join(' ')}
								/>
							),
					)}
				</svg>
				<Table>
					<thead>
						<tr>
							<th scope="col">Client</th>
							<th scope="col">Active</th>
							<th scope="col">Known build date</th>
							<th scope="col">Older than {days} days</th>
						</tr>
					</thead>
					<tbody>
						{series.map((client) => {
							const point = client.points[days]
							return (
								<tr key={client.client}>
									<th scope="row">
										{clientLabels[client.client]} (
										{client.client === 'cli' ? 'solid' : 'dashed'})
									</th>
									<td>{client.active.toLocaleString()}</td>
									<td>{client.known.toLocaleString()}</td>
									<td>
										{point && point.percent !== null
											? `${point.older.toLocaleString()} (${formatPercent(point.percent)})`
											: 'Not available'}
									</td>
								</tr>
							)
						})}
					</tbody>
				</Table>
				<p {...css({ '--color': colors.textMuted })}>
					Percentages exclude observations without a build date. The
					distinct-user view counts signed-in users once per client using their
					oldest known active build, including observations without an install
					ID.
				</p>
				<TextLink href="/admin/insights/client-versions.json">
					Read the JSON report
				</TextLink>
			</AccountManagementPanel>
		</AccountManagementShell>
	)
}
