import { css, type TokenamiProperties } from '@tokenami/css'
import { spacing } from '#universal/styles/tokens.ts'
import { Checkbox } from '../components/choice-controls.tsx'

export function AccountConnectedAppDisconnectOptions(props: {
	credentials: Array<{ id: string; name: string }>
	selectedIds: ReadonlySet<string>
	onChange: (ids: ReadonlySet<string>) => void
}) {
	if (props.credentials.length === 0) return null
	return (
		<div {...css(disconnectOptionsCss)}>
			{props.credentials.map((credential) => (
				<label key={credential.id} className={disconnectOptionClass}>
					<Checkbox
						checked={props.selectedIds.has(credential.id)}
						onChange={(event) => {
							const next = new Set(props.selectedIds)
							if (event.currentTarget.checked) next.add(credential.id)
							else next.delete(credential.id)
							props.onChange(next)
						}}
					/>
					<span>Also disconnect {credential.name}</span>
				</label>
			))}
		</div>
	)
}

const disconnectOptionsCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': spacing.xs,
}

const [disconnectOptionClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_xs)',
	'--color': 'var(--color_text)',
	'--font-size': 'var(--size_sm)',
	'--white-space': 'nowrap',
	'--{&_input}_accent-color': 'var(--color_primary)',
})()
