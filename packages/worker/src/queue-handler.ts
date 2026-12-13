import { handleDeadLetterQueueBatch } from "#worker/dead-letter/consumer.ts";
import { resolveDeadLetterQueue } from "#worker/dead-letter/queues.ts";
import { handleEmailDeliveryQueue } from "#worker/email/delivery-queue.ts";
import { handleCommunityActivityDispatchQueue } from "#worker/community/activity-dispatch-queue.ts";
import { handleCommunityListingPublishedDispatchQueue } from "#worker/community/listing-published-dispatch-queue.ts";
import { handlePlatformFeedbackDispatchQueue } from "#worker/platform-feedback/dispatch-queue.ts";
import { handlePackageEventsDispatchQueue } from "#worker/package-events/dispatch-queue.ts";
import { handleArtifactsRepoEventsQueue } from "#worker/repo/artifacts-event-queue.ts";
import { resolveWorkerQueue } from "#worker/queue-routes.ts";
import { handleWebhookDispatchQueue } from "#worker/webhooks/dispatch-queue.ts";

const unknownQueueRetryDelaySeconds = 30;

export async function handleQueueBatch(
  batch: MessageBatch<unknown>,
  env: Env,
  ctx: ExecutionContext,
) {
  const deadLetterQueue = resolveDeadLetterQueue(batch.queue);
  if (deadLetterQueue) {
    await handleDeadLetterQueueBatch(batch, env, deadLetterQueue);
    return;
  }
  const kind = resolveWorkerQueue(batch.queue);
  switch (kind) {
    case "email-delivery":
      await handleEmailDeliveryQueue(batch, env, ctx);
      return;
    case "artifacts-repo-events":
      await handleArtifactsRepoEventsQueue(batch, env, ctx);
      return;
    case "platform-feedback":
      await handlePlatformFeedbackDispatchQueue(batch, env, ctx);
      return;
    case "community-activity":
      await handleCommunityActivityDispatchQueue(batch, env, ctx);
      return;
    case "community-listing-published":
      await handleCommunityListingPublishedDispatchQueue(batch, env, ctx);
      return;
    case "package-events":
      await handlePackageEventsDispatchQueue(batch, env, ctx);
      return;
    case "webhook":
      await handleWebhookDispatchQueue(batch, env);
      return;
    case null:
      console.error("unknown-worker-queue", { queue: batch.queue });
      batch.retryAll({ delaySeconds: unknownQueueRetryDelaySeconds });
      return;
    default: {
      const unhandled: never = kind;
      throw new Error(`Unhandled worker queue ${String(unhandled)}`);
    }
  }
}
