import { PostHog } from 'posthog-node'
import type { PostHogOptions } from 'posthog-node'
import { getOrCreatePostHogClient, resetCachedPostHogClients, shutdownCachedPostHogClients } from './clientCache.js'

const EDGE_INITIALIZER_HINT =
    'Pass consistent serverOptions to getServerPostHog, createOnRequestError, and withPostHogProxy in the Edge runtime (createRegister is a no-op in Edge).'

// Share the Edge cache through globalThis so separate Edge bundles/chunks loaded
// in the same isolate reuse the same client and privacy-aware cache metadata.
const CACHE_KEY = Symbol.for('posthog-nextjs.edge-client-cache')
const cacheHolder = globalThis as typeof globalThis & { [CACHE_KEY]?: Map<string, Promise<PostHog> | PostHog> }
const cache = (cacheHolder[CACHE_KEY] ??= new Map<string, Promise<PostHog> | PostHog>())

export async function getOrCreateEdgeClient(projectToken: string, options?: Partial<PostHogOptions>): Promise<PostHog> {
    return getOrCreatePostHogClient(cache, PostHog, projectToken, options, {
        initializerHint: EDGE_INITIALIZER_HINT,
    })
}

export async function shutdownEdgeClients(shutdownTimeoutMs?: number): Promise<void> {
    await shutdownCachedPostHogClients(cache, shutdownTimeoutMs)
}

export async function resetEdgeClientCache(shutdownTimeoutMs?: number): Promise<void> {
    await resetCachedPostHogClients(cache, shutdownTimeoutMs)
}
