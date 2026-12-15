import { getOrCreateEdgeClient, shutdownEdgeClients } from './server/clientCache.edge.js'
import { getSharedServerPostHog, type ServerPostHog, type ServerPostHogOptions } from './server/getServerPostHog.js'

export type { ServerPostHog, ServerPostHogOptions } from './server/getServerPostHog.js'
export type { PostHogServerConfig } from './shared/config.js'

/**
 * Returns the shared Edge-runtime `posthog-node` client without reading Next.js
 * request APIs (`cookies()`, `headers()`, or `{ req, res }`).
 *
 * Because `registerPostHog` / `createRegister` is a no-op in the Edge runtime,
 * pass consistent `serverOptions` (such as `privacyMode` or `beforeSend`) across
 * Edge callers. `withContext()` is a pass-through in Edge, so pass `distinctId`
 * explicitly on calls.
 *
 * Inside Edge route handlers and middleware, prefer `await posthog.captureImmediate(...)`
 * or `await posthog.flush()` rather than {@link shutdownPostHog}.
 */
export async function getServerPostHog(options?: ServerPostHogOptions): Promise<ServerPostHog> {
    return getSharedServerPostHog(options, getOrCreateEdgeClient)
}

/**
 * Flushes, shuts down, and evicts all cached Edge-runtime PostHog clients in
 * the current isolate.
 *
 * Prefer `await posthog.flush()` or `await posthog.captureImmediate(...)` inside
 * Edge route handlers and middleware so warm isolates keep reusing their cached
 * client. Safe to call repeatedly or concurrently; teardown errors are logged
 * rather than thrown.
 */
export async function shutdownPostHog(shutdownTimeoutMs?: number): Promise<void> {
    await shutdownEdgeClients(shutdownTimeoutMs)
}
