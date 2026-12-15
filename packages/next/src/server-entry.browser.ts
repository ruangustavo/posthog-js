import type { ServerPostHog, ServerPostHogOptions } from './server/getServerPostHog.js'

export type { ServerPostHog, ServerPostHogOptions } from './server/getServerPostHog.js'
export type { PostHogServerConfig } from './shared/config.js'

export async function getServerPostHog(_options?: ServerPostHogOptions): Promise<ServerPostHog> {
    throw new Error(
        '[PostHog Next.js] getServerPostHog() from "@posthog/next/server" can only be used in server runtimes (Node.js or Edge), not in the browser.'
    )
}

export async function shutdownPostHog(_shutdownTimeoutMs?: number): Promise<void> {
    throw new Error(
        '[PostHog Next.js] shutdownPostHog() from "@posthog/next/server" can only be used in server runtimes (Node.js or Edge), not in the browser.'
    )
}
