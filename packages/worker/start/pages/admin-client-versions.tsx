/** @jsxImportSource @emotion/react */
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
import { RecordTable } from './record-table.tsx'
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
				<div css={{ display: 'flex', flexWrap: 'wrap', gap: spacing.md }}>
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
					css={{ display: 'block', width: '100%', maxWidth: 800 }}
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
				<RecordTable
					mode="none"
					ariaLabel="Older builds by client"
					columns={[
						{ key: 'client', label: 'Client', primary: true },
						{
							key: 'active',
							label: 'Active',
							align: 'end',
							sortType: 'number',
						},
						{
							key: 'known',
							label: 'Known build date',
							align: 'end',
							sortType: 'number',
						},
						{
							key: 'older',
							label: `Older than ${days} days`,
							align: 'end',
							sortType: 'number',
						},
					]}
					rows={series.map((client) => {
						const point = client.points[days]
						const hasPercent = point != null && point.percent !== null
						return {
							id: client.client,
							cells: {
								client: `${clientLabels[client.client]} (${client.client === 'cli' ? 'solid' : 'dashed'})`,
								active: client.active.toLocaleString(),
								known: client.known.toLocaleString(),
								older: hasPercent
									? `${point.older.toLocaleString()} (${formatPercent(point.percent)})`
									: 'Not available',
							},
							values: {
								active: client.active,
								known: client.known,
								older: hasPercent ? point.older : null,
							},
						}
					})}
					dataControls={{
						pageSize: false,
						exportName: 'admin-client-versions',
						visibilityKey: 'admin-client-versions',
					}}
				/>
				<p css={{ color: colors.textMuted }}>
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
