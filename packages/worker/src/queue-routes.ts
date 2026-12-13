import { communityActivityDispatchQueueName } from "#worker/community/activity-dispatch-queue-names.ts";
import { communityListingPublishedDispatchQueueName } from "#worker/community/listing-published-dispatch-queue-names.ts";
import { emailDeliveryQueueName } from "#worker/email/delivery-queue-names.ts";
import { packageEventsDispatchQueueName } from "#worker/package-events/dispatch-queue-names.ts";
import { platformFeedbackDispatchQueueName } from "#worker/platform-feedback/dispatch-queue-names.ts";
import { artifactsRepoEventsQueueName } from "#worker/repo/artifacts-event-queue-names.ts";
import { webhookDispatchQueueName } from "#worker/webhooks/dispatch-queue-names.ts";

/**
 * Every source queue `handleQueueBatch` (queue-handler.ts) routes, by its
 * production name. The handler's switch is exhaustive over these keys, and
 * `npm run queue-consumers:check` fails when a wrangler config declares a
 * consumer that resolves to none of them (or to a dead-letter queue).
 * Import-free of handlers so the build-time check can load it in Node.
 */
export const workerQueueRoutes = {
  "email-delivery": emailDeliveryQueueName,
  "artifacts-repo-events": artifactsRepoEventsQueueName,
  "platform-feedback": platformFeedbackDispatchQueueName,
  "community-activity": communityActivityDispatchQueueName,
  "community-listing-published": communityListingPublishedDispatchQueueName,
  "package-events": packageEventsDispatchQueueName,
  webhook: webhookDispatchQueueName,
} as const;

export type KnownWorkerQueue = keyof typeof workerQueueRoutes;

/**
 * Production queues are `kody-<suffix>`. Preview copies are
 * `<worker><suffix>` (`kody-pr-42-platform-feedback-dispatch`). The suffix
 * stays at the end even when the worker name is truncated.
 */
function deployedQueueMatches(batchQueue: string, productionQueueName: string) {
  if (batchQueue === productionQueueName) return true;
  const suffix = productionQueueName.slice("kody".length);
  return suffix.startsWith("-") && batchQueue.endsWith(suffix);
}

export function resolveWorkerQueue(
  batchQueue: string,
): KnownWorkerQueue | null {
  for (const kind of Object.keys(
    workerQueueRoutes,
  ) as Array<KnownWorkerQueue>) {
    if (deployedQueueMatches(batchQueue, workerQueueRoutes[kind])) return kind;
  }
  return null;
}
