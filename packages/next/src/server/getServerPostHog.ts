import type { PostHog, PostHogOptions } from 'posthog-node'
import {
    getProjectTokenOption,
    normalizeConfigValue,
    resolveHostOrDefault,
    resolveProjectToken,
    type ProjectTokenOptions,
} from '../shared/config.js'
import { guardSingletonMutators, type SingletonMutatorGuardOptions } from './guardSingletonMutators.js'

/**
 * The server-side `posthog-node` client instance type.
 *
 * Re-exported under a server-specific name so consumers can type server
 * helpers without installing `posthog-node` directly or colliding with the
 * browser `PostHog` type from `posthog-js`.
 */
export type ServerPostHog = PostHog

export interface ServerPostHogOptions extends ProjectTokenOptions {
    /** PostHog host. Defaults to `NEXT_PUBLIC_POSTHOG_HOST`, then `https://us.i.posthog.com`. */
    host?: string
    /**
     * Additional `posthog-node` options for the shared server-side client.
     *
     * In the Node.js runtime, when `registerPostHog` / `createRegister` in
     * `instrumentation.ts` has already initialized the shared client, omit
     * shared options here so this caller reuses that client and inherits its
     * privacy protections (`beforeSend`, `traces.beforeSpanSend`, `privacyMode`,
     * `disabled`, `defaultOptIn: false`). In the Edge runtime (`register` is a no-op),
     * pass consistent `serverOptions` across Edge handlers.
     */
    serverOptions?: Partial<PostHogOptions>
}

type GetOrCreateServerClient = (projectToken: string, options?: Partial<PostHogOptions>) => Promise<PostHog>

const SHARED_SERVER_CLIENT_GUARD_OPTIONS: SingletonMutatorGuardOptions = {
    clientLabel: 'the shared server client',
    reason: 'because it would mutate the shared PostHog singleton.',
    shutdownHint:
        ' Use "flush()" to drain queued events, or call "shutdownPostHog()" from "@posthog/next/server" on process exit.',
}

export async function getSharedServerPostHog(
    options: ServerPostHogOptions | undefined,
    getOrCreateClient: GetOrCreateServerClient
): Promise<ServerPostHog> {
    const opts = options ?? {}
    const resolvedProjectToken = resolveProjectToken(getProjectTokenOption(opts))
    const host = resolveHostOrDefault(normalizeConfigValue(opts.host) ?? opts.serverOptions?.host)
    const resolvedOptions: Partial<PostHogOptions> = {
        ...opts.serverOptions,
        host,
    }
    const client = await getOrCreateClient(resolvedProjectToken ?? '', resolvedOptions)
    return guardSingletonMutators(client, SHARED_SERVER_CLIENT_GUARD_OPTIONS)
}
