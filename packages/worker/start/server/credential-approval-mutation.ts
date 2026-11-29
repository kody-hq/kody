// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	credentialProposalSchema,
	packageCredentialChangesSchema,
} from '#universal/credential-mutations.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
export const approvePackageCredentials = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			username: z.string().min(1),
			kodyId: z.string().min(1),
			proposal: credentialProposalSchema,
			proposalId: z.string().trim().min(1).nullish(),
			fingerprint: z.string().min(1),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteMutation({}, ({ env, request, user }) =>
					Effect.gen(function* () {
						const { loadPackageMappingScopeForViewer } =
							yield* loadServerModule(
								'../../src/app/package-credentials-access.ts',
								() => import('../../src/app/package-credentials-access.ts'),
							)
						const scope = yield* legacy(
							'loadPackageMappingScopeForViewer',
							() =>
								loadPackageMappingScopeForViewer({
									env,
									request,
									user,
									username: data.username,
									kodyId: data.kodyId,
								}),
						)
						if (!scope)
							return yield* Effect.fail(new Error('Package not found.'))
						const { approveCredentialProposal } = yield* loadServerModule(
							'../../src/credentials/credential-approval.ts',
							() => import('../../src/credentials/credential-approval.ts'),
						)
						const outcome = yield* legacy('approveCredentialProposal', () =>
							approveCredentialProposal({
								scope,
								proposal: data.proposal,
								fingerprint: data.fingerprint,
								proposalId: data.proposalId,
							}),
						)
						if (outcome.status === 'approved')
							return { ok: true as const, view: outcome.view }
						return {
							ok: false as const,
							view: outcome.view,
							error:
								outcome.status === 'invalid'
									? 'This proposal has errors to fix before it can be approved.'
									: outcome.status === 'stale'
										? 'Credentials or mappings changed since you reviewed this proposal. Review the updated changes and approve again.'
										: outcome.message,
						}
					}),
				)
			}),
		),
	)
export const savePackageCredentialMappings = createServerFn({ method: 'POST' })
	.validator(
		packageCredentialChangesSchema.safeExtend({
			username: z.string().min(1),
			kodyId: z.string().min(1),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteMutation({}, ({ env, request, user }) =>
					Effect.gen(function* () {
						const { loadPackageMappingScopeForViewer } =
							yield* loadServerModule(
								'../../src/app/package-credentials-access.ts',
								() => import('../../src/app/package-credentials-access.ts'),
							)
						const scope = yield* legacy(
							'loadPackageMappingScopeForViewer',
							() =>
								loadPackageMappingScopeForViewer({
									env,
									request,
									user,
									username: data.username,
									kodyId: data.kodyId,
								}),
						)
						if (!scope)
							return yield* Effect.fail(new Error('Package not found.'))
						const { mutatePackageCredentialMappings } = yield* loadServerModule(
							'../../src/app/handlers/package-credentials.ts',
							() => import('../../src/app/handlers/package-credentials.ts'),
						)
						return (yield* legacy('mutatePackageCredentialMappings', () =>
							mutatePackageCredentialMappings({
								scope,
								body: { changes: data.changes, enablements: data.enablements },
							}),
						)).data
					}),
				)
			}),
		),
	)
