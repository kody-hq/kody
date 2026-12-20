import { css } from '@tokenami/css'
import { FileAnchorMarker } from '../file-anchor-markers.tsx'
import { parseCsvPreview } from '#universal/csv-preview.ts'
import { colors, typography, spacing } from '#universal/styles/tokens.ts'
import { WorkspaceFileStatus } from '../workspace-file-status.tsx'
const hover = colors.borderSubtle
export function CsvPreview({ content }: { content: string }) {
	const rows = parseCsvPreview(content)
	if (!rows)
		return (
			<pre
				{...css({
					'--margin': 0,
					'--padding': `${spacing.md} ${spacing.md}`,
					'--font-family': typography.fontFamilyMono,
					'--font-size': typography.fontSize.sm,
					'--white-space': 'pre-wrap',
					'--overflow-wrap': 'anywhere',
				})}
			>
				{content}
			</pre>
		)
	const [header, ...body] = rows
	if (!header) return <WorkspaceFileStatus message="This CSV is empty." />
	return (
		<div
			{...css({
				'--overflow': 'auto',
				'--max-height': '60vh',
				'--border': `1px solid ${colors.border}`,
				'--border-radius': '6px',
			})}
		>
			{/* oxlint-disable-next-line kody-custom/no-raw-table -- dense file preview with a sticky header and hover rows. */}
			<table
				aria-label="CSV preview"
				{...css({
					'--width': '100%',
					'--border-spacing': '0',
					'--font-size': typography.fontSize.xs,
					'--{&_th,&_td}_text-align': 'start',
					'--{&_th,&_td}_padding': `${spacing.xs} ${spacing.sm}`,
					'--{&_th,&_td}_white-space': 'pre-wrap',
					'--{&_th,&_td}_border-bottom': `1px solid ${colors.borderSubtle}`,
					'--{&_th}_position': 'sticky',
					'--{&_th}_top': '0',
					'--{&_th}_background': colors.background,
					'--{&_tr:last-child_td}_border-bottom': '0',
					'--{&_tbody_tr:hover}_background': hover,
				})}
			>
				<thead>
					<tr>
						{header.map((cell, i) => (
							<th key={i} scope="col" data-csv-row={0} data-csv-column={i}>
								{cell}
								<FileAnchorMarker
									label="Open header comment"
									matches={(anchor) =>
										anchor.kind === 'csv' &&
										anchor.row === 0 &&
										anchor.column === i
									}
								/>
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{body.map((cells, i) => (
						<tr key={i}>
							{cells.map((cell, j) => (
								<td key={j} data-csv-row={i + 1} data-csv-column={j}>
									{cell}
									<FileAnchorMarker
										label="Open cell comment"
										matches={(anchor) =>
											anchor.kind === 'csv' &&
											anchor.row === i + 1 &&
											anchor.column === j
										}
									/>
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	)
}
