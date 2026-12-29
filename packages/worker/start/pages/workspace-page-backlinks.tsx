/** @jsxImportSource @emotion/react */
import { Button } from '../components/button.tsx'
import { useRef, useState } from 'react'
import { readPageBacklinks } from '#start/server/files'
import { spacing, colors } from '#universal/styles/tokens.ts'
import { SiteLink } from '../components/site-link.tsx'

export function PageBacklinks({
	orgSlug,
	fileId,
}: {
	orgSlug: string
	fileId: string
}) {
	const [result, setResult] =
		useState<Awaited<ReturnType<typeof readPageBacklinks>>>()
	const [loading, setLoading] = useState(false)
	const [error, setError] = useState(false)
	const inFlight = useRef(false)
	async function load(cursor?: string) {
		if (inFlight.current) return
		inFlight.current = true
		setLoading(true)
		setError(false)
		try {
			const page = await readPageBacklinks({
				data: { orgSlug, fileId, cursor },
			})
			setResult((previous) => ({
				...page,
				pages: Array.from(
					new Map(
						[...(cursor ? (previous?.pages ?? []) : []), ...page.pages].map(
							(file) => [file.id, file],
						),
					).values(),
				).sort((a, b) => a.name.localeCompare(b.name)),
			}))
		} catch {
			setError(true)
		} finally {
			inFlight.current = false
			setLoading(false)
		}
	}
	return (
		<details
			css={{ marginTop: `calc(${spacing.xs} * 12 / 4)` }}
			onToggle={(event) => {
				if (event.currentTarget.open && !result) void load()
			}}
		>
			<summary css={{ color: colors.textMuted, cursor: 'pointer' }}>
				Linked from
			</summary>
			{result && result.pages.length > 0 && (
				<ul
					aria-label="Linked from"
					css={{
						margin: `calc(${spacing.xs} * 6 / 4) 0`,
						paddingInlineStart: `calc(${spacing.xs} * 18 / 4)`,
					}}
				>
					{result.pages.map(({ id, name }) => (
						<li key={id}>
							<SiteLink href={`/@${orgSlug}/-/files?file=${id}`}>
								{name}
							</SiteLink>
						</li>
					))}
				</ul>
			)}
			{!loading &&
				!error &&
				result &&
				!result.pages.length &&
				!result.nextCursor && (
					<div css={{ color: colors.textMuted }}>No links to this Page</div>
				)}
			{loading && (
				<div role="status" css={{ color: colors.textMuted }}>
					Finding links…
				</div>
			)}
			{(error || result?.nextCursor) && (
				<Button
					variant="ghost"
					size="sm"
					type="button"
					disabled={loading}
					onClick={() => void load(result?.nextCursor ?? undefined)}
				>
					{error ? 'Retry loading links' : 'Check older Pages'}
				</Button>
			)}
		</details>
	)
}
