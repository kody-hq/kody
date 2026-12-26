/** @jsxImportSource @emotion/react */
import { FileAnchorMarker } from '../file-anchor-markers.tsx'
import { parseCsvPreview } from '#universal/csv-preview.ts'
import { colors, typography, spacing } from '#universal/styles/tokens.ts'
import { WorkspaceFileStatus } from '../workspace-file-status.tsx'
const hover = colors.borderSubtle
export function CsvPreview({
	content,
	fill = false,
}: {
	content: string
	/** In a flex column: take up to the height left and scroll inside it. */
	fill?: boolean
}) {
	const rows = parseCsvPreview(content)
	if (!rows)
		return (
			<pre
				css={{
					margin: 0,
					padding: `${spacing.md} ${spacing.md}`,
					fontFamily: typography.fontFamilyMono,
					fontSize: typography.fontSize.sm,
					whiteSpace: 'pre-wrap',
					overflowWrap: 'anywhere',
				}}
			>
				{content}
			</pre>
		)
	const [header, ...body] = rows
	if (!header) return <WorkspaceFileStatus message="This CSV is empty." />
	return (
		<div
			css={{
				overflow: 'auto',
				...(fill
					? {
							flex: '0 1 auto',
							minHeight: 160,
							// A phone pane grows with its content, so the table keeps a
							// height of its own there and its header stays in view.
							'@media (max-width: 760px)': { maxHeight: '70dvh' },
						}
					: { maxHeight: '60vh' }),
				border: `1px solid ${colors.border}`,
				borderRadius: 6,
			}}
		>
			{/* oxlint-disable-next-line kody-custom/no-raw-table -- dense file preview with a sticky header and hover rows. */}
			<table
				aria-label="CSV preview"
				css={{
					// Columns keep their content width and the box scrolls sideways, so
					// a narrow screen does not break every cell onto several lines.
					width: 'max-content',
					minWidth: '100%',
					borderSpacing: 0,
					fontSize: typography.fontSize.xs,
					'& th, & td': {
						textAlign: 'start',
						verticalAlign: 'top',
						padding: `${spacing.xs} ${spacing.sm}`,
						whiteSpace: 'pre-wrap',
						overflowWrap: 'anywhere',
						// Long text wraps inside its own column instead of widening the table forever.
						maxWidth: 'min(72ch, 80vw)',
						borderBottom: `1px solid ${colors.borderSubtle}`,
					},
					'& th': {
						position: 'sticky',
						top: 0,
						zIndex: 1,
						whiteSpace: 'nowrap',
						background: colors.background,
						borderBottomColor: colors.border,
					},
					'& tr:last-child td': { borderBottom: 0 },
					'& tbody tr:hover': { background: hover },
				}}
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
