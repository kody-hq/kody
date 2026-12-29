/** @jsxImportSource @emotion/react */
import { useId, useState } from 'react'
import {
	type ProfileHierarchyItem,
	ancestorIds,
	buildProfileTree,
	filterProfileTree,
	initialCollapsedProfiles,
} from '#universal/profiles.ts'
import {
	descriptionCss,
	fieldCss,
	fieldLabelCss,
} from '#universal/styles/style-primitives.ts'
import { spacing } from '#universal/styles/tokens.ts'
import { Badge } from './badge.tsx'
import { Input } from './input.tsx'
import { ProfileTree } from './profile-tree.tsx'

type PickerProfile = ProfileHierarchyItem & { orgSlug?: string }

const nothingCollapsed: ReadonlySet<string> = new Set()

export function ProfilePicker<Profile extends PickerProfile>(props: {
	label: string
	profiles: ReadonlyArray<Profile>
	/** Selected profile id, or `''` for none. */
	value: string
	onChange: (id: string) => void
	/** Submits the selected id with the surrounding form. */
	name?: string
	searchPlaceholder?: string
	/** Muted text after the name; hidden on narrow screens. */
	describe?: (profile: Profile) => string
}) {
	const labelId = useId()
	const orgSlugs = new Set(props.profiles.map((profile) => profile.orgSlug))
	const tree = [...orgSlugs].flatMap((slug) =>
		buildProfileTree(props.profiles.filter(({ orgSlug }) => orgSlug === slug)),
	)
	const [query, setQuery] = useState('')
	const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() =>
		initialCollapsedProfiles(tree, props.value),
	)
	const [searchCollapsed, setSearchCollapsed] = useState(nothingCollapsed)
	const filter = query.trim().toLowerCase()
	const matches = (profile: Profile) =>
		`${profile.name} @${profile.orgSlug ?? ''}`.toLowerCase().includes(filter)
	const selected = props.profiles.find((profile) => profile.id === props.value)

	return (
		<div css={{ display: 'grid', gap: spacing.sm, minWidth: 0 }}>
			{props.profiles.length > 1 ? (
				<label css={fieldCss}>
					<span css={fieldLabelCss}>Find an agent profile</span>
					<Input
						type="search"
						placeholder={props.searchPlaceholder ?? 'Search profiles'}
						value={query}
						onChange={(event) => {
							setQuery(event.currentTarget.value)
							setSearchCollapsed(nothingCollapsed)
						}}
						onKeyDown={(event) => {
							if (event.key === 'Enter') event.preventDefault()
						}}
					/>
				</label>
			) : null}
			<div css={{ display: 'grid', gap: spacing.xs, minWidth: 0 }}>
				<span id={labelId} css={fieldLabelCss}>
					{props.label}
				</span>
				{props.name && selected ? (
					<input type="hidden" name={props.name} value={selected.id} />
				) : null}
				<div
					css={{
						maxHeight: '13.5rem',
						overflowY: 'auto',
						scrollbarGutter: 'stable',
					}}
				>
					<ProfileTree
						aria-labelledby={labelId}
						selectionMark
						tree={
							filter
								? filterProfileTree(
										tree,
										(profile) => profile.id === props.value || matches(profile),
									)
								: tree
						}
						selectedId={selected?.id ?? null}
						onSelect={(id) => {
							const path = new Set(ancestorIds(tree, id))
							setCollapsed(
								(current) =>
									new Set([...current].filter((entry) => !path.has(entry))),
							)
							props.onChange(id)
						}}
						collapsed={filter ? searchCollapsed : collapsed}
						onCollapsedChange={filter ? setSearchCollapsed : setCollapsed}
						itemLabel={({ profile }) =>
							[
								profile.name,
								profile.orgSlug && `@${profile.orgSlug}`,
								props.describe?.(profile),
							]
								.filter(Boolean)
								.join(', ')
						}
						renderDetails={({ profile, level }) => (
							<>
								{profile.orgSlug && level === 1 ? (
									<Badge>@{profile.orgSlug}</Badge>
								) : null}
								{props.describe ? (
									<span
										css={{
											...descriptionCss,
											'@media (max-width: 30rem)': { display: 'none' },
										}}
									>
										{props.describe(profile)}
									</span>
								) : null}
							</>
						)}
					/>
				</div>
			</div>
			{filter && !props.profiles.some(matches) ? (
				<p role="status" css={descriptionCss}>
					No matching profiles.
				</p>
			) : null}
		</div>
	)
}
