import { z } from 'zod'
import { packageSourceFiles } from '#worker/credentials/credential-needs-closure.ts'
import { evaluateLegacyMigration } from '#worker/credentials/legacy-migration-approvals.ts'
import { legacyMigrationOutcomeSchema } from '#worker/credentials/legacy-migration-outcomes.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { getSavedPackageByIdInAnyOrg } from '#worker/package-registry/repo.ts'
import { readArtifactTreeAtCommit } from '#worker/repo/artifact-file.ts'
import { readEntitySourceById } from '#worker/repo/entity-sources.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	adminCapabilityAccess,
	resolveActingAdminPerson,
} from './admin-shared.ts'

const inputSchema = z.object({
	packageId: z.string().trim().min(1),
	candidate: z.discriminatedUnion('kind', [
		z.object({
			kind: z.literal('revision'),
			commit: z.string().regex(/^[a-f0-9]{40}$/),
		}),
		z.object({
			kind: z.literal('source'),
			files: z.record(z.string().min(1), z.string()),
		}),
	]),
})

export const adminLegacyCredentialMigrationPreviewCapability =
	defineDomainCapability(capabilityDomainNames.admin, {
		...adminCapabilityAccess,
		name: 'adminLegacyCredentialMigrationPreview',
		contextRuns: 'deny',
		description:
			'Preview the serving-advance legacy credential proof for a saved package and a candidate Git revision or saved source files. Returns need keys and proof outcomes only. Does not publish, write mappings, or approve needs.',
		inputSchema,
		outputSchema: z.object({
			baseline_commit: z.string(),
			outcomes: z.array(legacyMigrationOutcomeSchema),
		}),
		async handler(args, ctx) {
			await resolveActingAdminPerson(ctx)
			const saved = await getSavedPackageByIdInAnyOrg(
				ctx.env.APP_DB,
				args.packageId,
			)
			const source =
				saved && (await readEntitySourceById(ctx.env.APP_DB, saved.sourceId))
			if (
				!source ||
				!saved ||
				source.entity_kind !== 'package' ||
				source.entity_id !== saved.id ||
				source.user_id !== saved.userId
			)
				throw new McpCallerError('Saved package source is unavailable.')
			if (!source.serving_commit)
				throw new McpCallerError(
					'The package has no verified serving revision.',
				)
			const candidate = args.candidate
			const commit =
				candidate.kind === 'revision' ? candidate.commit : 'candidate-source'
			if (commit === source.serving_commit)
				return { baseline_commit: source.serving_commit, outcomes: [] }
			const files =
				candidate.kind === 'source'
					? candidate.files
					: await readArtifactTreeAtCommit({
							env: ctx.env,
							repoId: source.repo_id,
							commit,
							publishSourceRoot: source.source_root,
							allowTokenMint: false,
						})
			if (!files)
				throw new McpCallerError(
					'Candidate revision is unavailable through read-only lookup. Supply candidate source files instead.',
				)
			const { manifestContent } = packageSourceFiles({ source, files })
			if (manifestContent === null)
				throw new McpCallerError('Candidate package manifest is unavailable.')
			try {
				parseAuthoredPackageJson({
					content: manifestContent,
					mode: 'published',
				})
			} catch {
				throw new McpCallerError('Candidate package manifest is invalid.')
			}
			const evaluation = await evaluateLegacyMigration({
				env: ctx.env,
				source,
				commit,
				candidate: {
					files,
					manifestPath: source.manifest_path,
					sourceRoot: source.source_root,
				},
			})
			return {
				baseline_commit: source.serving_commit,
				outcomes: evaluation?.outcomes ?? [],
			}
		},
	})
