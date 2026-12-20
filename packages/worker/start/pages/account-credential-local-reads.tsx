import { css } from '@tokenami/css'
import { Table } from '../components/table.tsx'
import { Button } from '../components/button.tsx'

import { useState } from 'react'
import { SiteLink } from '../components/site-link.tsx'
import { TimestampValue } from './account-management-components.tsx'
import { useCredentialMutation } from '../credential-mutation.ts'
import { saveCredentialLocalReads } from '#start/server/credential-local-reads'
import type { CredentialLocalReadsView } from '#universal/credentials-list.ts'
import type { LocalReadsIneligibility } from '#universal/credential-local-reads-eligibility.ts'
import {
	cardTitleCss,
	descriptionCss,
	fieldCss,
	fieldLabelCss,
} from '#universal/styles/style-primitives.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'

const localReadsAnchor = 'local-reads'

const [mutedClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
})()

function localReadsExplanation(vault: boolean) {
	return vault
		? 'Turning this on lets anyone who can use this provider copy every secret it returns to their computer. Kody gets the current value each time.'
		: 'Turning this on lets anyone who can use this secret copy its value to their computer. Agents also need permission to read secrets locally. Turning this off won’t erase copies already made.'
}

function commandLabel(command: 'run' | 'get') {
	return command === 'run' ? 'kody run' : 'kody secret get'
}

/** Turn local reads on or off; the server checks the website session and write access. */
function useLocalReadsSwitch(input: {
	orgSlug: string
	credentialId: string
	enabled: boolean
}) {
	const [saved, setSaved] = useState<{ from: boolean; to: boolean } | null>(
		null,
	)
	const [error, setError] = useState<string | null>(null)
	const mutation = useCredentialMutation(
		{ orgSlug: input.orgSlug },
		(enabled: boolean) =>
			saveCredentialLocalReads({
				data: {
					orgSlug: input.orgSlug,
					credentialId: input.credentialId,
					enabled,
				},
			}),
	)
	const enabled =
		saved && saved.from === input.enabled ? saved.to : input.enabled
	async function change(next: boolean) {
		setError(null)
		try {
			const result = await mutation.mutateAsync(next)
			setSaved({ from: input.enabled, to: result.enabled })
		} catch (caught) {
			setError(
				caught instanceof Error
					? caught.message
					: 'Kody could not change local reads.',
			)
		}
	}
	return { enabled, change, error, pending: mutation.isPending }
}

/** The credential page's link to its Local reads field, showing the state. */
export function LocalReadsStateLink(props: { state: string }) {
	return (
		<SiteLink href={`#${localReadsAnchor}`} data-testid="local-reads-entry">
			{props.state}
		</SiteLink>
	)
}

/** Why this credential cannot be read locally, and the step that fixes it. */
export function CredentialLocalReadsIneligible(props: {
	ineligibility: LocalReadsIneligibility
}) {
	const { fix, reason } = props.ineligibility
	return (
		<div {...css(fieldCss)} id={localReadsAnchor}>
			<span {...css(fieldLabelCss)}>Local reads</span>
			<div {...css({ '--display': 'grid', '--gap': spacing.sm })}>
				<p
					{...css({ '--margin': 0, '--color': colors.text })}
					data-testid="local-reads-state"
				>
					Not available.
				</p>
				<p className={mutedClass} data-testid="local-reads-ineligible-reason">
					{reason}
				</p>
				{fix ? (
					<div>
						<Button href={fix.href} variant="secondary">
							{fix.label}
						</Button>
					</div>
				) : null}
			</div>
		</div>
	)
}

/** Local reads failed to load, which is not the same as "not supported". */
export function CredentialLocalReadsUnavailable() {
	return (
		<div {...css(fieldCss)} id={localReadsAnchor}>
			<span {...css(fieldLabelCss)}>Local reads</span>
			<p className={mutedClass} data-testid="local-reads-unavailable">
				Kody could not load local reads right now. Reload to try again.
			</p>
		</div>
	)
}

export function CredentialLocalReadsSection(props: {
	view: CredentialLocalReadsView
	orgSlug: string
	vault: boolean
}) {
	const { view } = props
	const toggle = useLocalReadsSwitch({
		orgSlug: props.orgSlug,
		credentialId: view.credentialId,
		enabled: view.enabled,
	})
	return (
		<div {...css(fieldCss)} id={localReadsAnchor}>
			<span {...css(fieldLabelCss)}>Local reads</span>
			<div {...css({ '--display': 'grid', '--gap': spacing.sm })}>
				<p
					{...css({ '--margin': 0, '--color': colors.text })}
					data-testid="local-reads-state"
				>
					{toggle.enabled ? 'On.' : 'Off.'}{' '}
					{view.lastReadAt ? (
						<>
							Last local read <TimestampValue value={view.lastReadAt} />.
						</>
					) : (
						'Never read locally.'
					)}
				</p>
				<p className={mutedClass}>{localReadsExplanation(props.vault)}</p>
				{view.canChange ? (
					<div>
						<Button
							type="button"
							variant={toggle.enabled ? 'secondary' : 'primary'}
							disabled={toggle.pending}
							onClick={() => void toggle.change(!toggle.enabled)}
							data-testid="local-reads-toggle"
						>
							{toggle.enabled ? 'Turn off local reads' : 'Turn on local reads'}
						</Button>
					</div>
				) : view.manageHref ? (
					<p className={mutedClass}>
						This is your personal secret.{' '}
						<SiteLink href={view.manageHref}>
							Change local reads on your own credentials page
						</SiteLink>
						.
					</p>
				) : (
					<p className={mutedClass}>
						Only a person with write access to this secret can change local
						reads.
					</p>
				)}
				{toggle.error ? (
					<p role="alert" {...css({ '--margin': 0, '--color': colors.danger })}>
						{toggle.error}
					</p>
				) : null}
				<p className={mutedClass}>
					Turning local reads off stops new reads. Programs that already read a
					value keep it.
				</p>
				{view.reads ? <LocalReadsList reads={view.reads} /> : null}
			</div>
		</div>
	)
}

function LocalReadsList(props: {
	reads: NonNullable<CredentialLocalReadsView['reads']>
}) {
	if (props.reads.length === 0) {
		return <p className={mutedClass}>No local reads in the last 90 days.</p>
	}
	return (
		<div {...css({ '--overflow-x': 'auto' })}>
			<Table aria-label="Local reads">
				<thead>
					<tr>
						<th>When</th>
						<th>Who</th>
						<th>Device or token</th>
						<th>Command</th>
						<th>IP</th>
						<th>Result</th>
					</tr>
				</thead>
				<tbody>
					{props.reads.map((read) => (
						<tr key={read.id}>
							<td>
								<TimestampValue value={read.createdAt} />
							</td>
							<td>
								{read.who ?? 'Unknown'}
								{read.profile ? ` as profile ${read.profile}` : ''}
							</td>
							<td>{read.device ?? 'Unknown'}</td>
							<td>{commandLabel(read.command)}</td>
							<td>{read.ip ?? 'Unknown'}</td>
							<td>
								{read.allowed
									? 'Read'
									: `Refused: ${read.refusal ?? 'Refused'}`}
							</td>
						</tr>
					))}
				</tbody>
			</Table>
			<p className={mutedClass}>
				Kody keeps local reads for 90 days. Values are never recorded.
			</p>
		</div>
	)
}

export type LocalReadsApprovalProps = {
	orgSlug: string
	approval:
		| {
				ok: true
				credentialId: string
				name: string
				vault: boolean
				enabled: boolean
				canChange: boolean
				detailHref: string
		  }
		| {
				ok: false
				message: string
				name: string | null
				fix: LocalReadsIneligibility['fix']
				detailHref: string | null
		  }
}

/** The page a refused CLI read links to: one button turns local reads on. */
export function LocalReadsApprovalPage(props: LocalReadsApprovalProps) {
	const { approval } = props
	if (!approval.ok) {
		return (
			<section
				{...css({
					'--display': 'grid',
					'--gap': spacing.md,
					'--max-width': '40rem',
				})}
				data-testid="local-reads-ineligible"
			>
				<h1 {...css(cardTitleCss)}>
					{approval.name ? (
						<>
							Local reads are not available for <code>{approval.name}</code>
						</>
					) : (
						'Secret not found'
					)}
				</h1>
				<p {...css(descriptionCss)} data-testid="local-reads-ineligible-reason">
					{approval.message}
				</p>
				{approval.fix || approval.detailHref ? (
					<div
						{...css({
							'--display': 'flex',
							'--flex-wrap': 'wrap',
							'--gap': spacing.sm,
						})}
					>
						{approval.fix ? (
							<Button href={approval.fix.href} variant="primary">
								{approval.fix.label}
							</Button>
						) : null}
						{approval.detailHref ? (
							<Button href={approval.detailHref} variant="secondary">
								Open the secret&apos;s page
							</Button>
						) : null}
					</div>
				) : null}
			</section>
		)
	}
	return <LocalReadsApprovalForm orgSlug={props.orgSlug} approval={approval} />
}

function LocalReadsApprovalForm(props: {
	orgSlug: string
	approval: Extract<LocalReadsApprovalProps['approval'], { ok: true }>
}) {
	const { approval } = props
	const toggle = useLocalReadsSwitch({
		orgSlug: props.orgSlug,
		credentialId: approval.credentialId,
		enabled: approval.enabled,
	})
	return (
		<section
			{...css({
				'--display': 'grid',
				'--gap': spacing.md,
				'--max-width': '40rem',
			})}
			data-testid="local-reads-approval"
		>
			<h1 {...css(cardTitleCss)}>
				Turn on local reads for{' '}
				{approval.vault ? 'the secret provider' : 'the secret'}{' '}
				<code>{approval.name}</code>?
			</h1>
			<p {...css(descriptionCss)}>{localReadsExplanation(approval.vault)}</p>
			<p className={mutedClass}>
				Local reads stay on until a person turns them off. Every read is listed
				on the secret&apos;s page, without the value.
			</p>
			{toggle.enabled ? (
				<p {...css({ '--margin': 0, '--color': colors.text })} role="status">
					Local reads are on for <code>{approval.name}</code>. Run your command
					again.
				</p>
			) : approval.canChange ? (
				<div>
					<Button
						type="button"
						variant="primary"
						size="lg"
						disabled={toggle.pending}
						onClick={() => void toggle.change(true)}
						data-testid="local-reads-approve"
					>
						Turn on local reads
					</Button>
				</div>
			) : (
				<p className={mutedClass}>
					You can use this secret, but only a person with write access to it can
					turn on local reads. Ask one of them to open this page.
				</p>
			)}
			{toggle.error ? (
				<p role="alert" {...css({ '--margin': 0, '--color': colors.danger })}>
					{toggle.error}
				</p>
			) : null}
			<div>
				<Button href={approval.detailHref} variant="secondary">
					Open the secret&apos;s page
				</Button>
			</div>
		</section>
	)
}
