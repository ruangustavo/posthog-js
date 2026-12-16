// @vitest-environment node
vi.mock('server-only', () => ({}))

type MockClient = {
    id: number
    projectToken: string
    options?: Record<string, unknown>
    capture: ReturnType<typeof vi.fn>
    captureImmediate: ReturnType<typeof vi.fn>
    flush: ReturnType<typeof vi.fn>
    evaluateFlags: ReturnType<typeof vi.fn>
    withContext: ReturnType<typeof vi.fn>
    shutdown: ReturnType<typeof vi.fn>
    optOut: ReturnType<typeof vi.fn>
    optIn: ReturnType<typeof vi.fn>
    disable: ReturnType<typeof vi.fn>
    enable: ReturnType<typeof vi.fn>
    register: ReturnType<typeof vi.fn>
    unregister: ReturnType<typeof vi.fn>
    registerOptions: ReturnType<typeof vi.fn>
    unregisterOptions: ReturnType<typeof vi.fn>
    overrideFeatureFlags: ReturnType<typeof vi.fn>
    debug: ReturnType<typeof vi.fn>
    setPersistedProperty: ReturnType<typeof vi.fn>
    on: ReturnType<typeof vi.fn>
    logger: { info: ReturnType<typeof vi.fn> }
}

const { mockPostHogConstructor, createdClients } = vi.hoisted(() => {
    const createdClients: MockClient[] = []
    const mockPostHogConstructor = vi.fn((projectToken: string, options?: Record<string, unknown>) => {
        const client: MockClient = {
            id: createdClients.length + 1,
            projectToken,
            options,
            capture: vi.fn(),
            captureImmediate: vi.fn().mockResolvedValue(undefined),
            flush: vi.fn().mockResolvedValue(undefined),
            evaluateFlags: vi.fn().mockResolvedValue({}),
            withContext: vi.fn((_ctx, fn) => fn()),
            shutdown: vi.fn().mockResolvedValue(undefined),
            optOut: vi.fn().mockResolvedValue(undefined),
            optIn: vi.fn().mockResolvedValue(undefined),
            disable: vi.fn().mockResolvedValue(undefined),
            enable: vi.fn().mockResolvedValue(undefined),
            register: vi.fn().mockResolvedValue(undefined),
            unregister: vi.fn().mockResolvedValue(undefined),
            registerOptions: vi.fn().mockResolvedValue(undefined),
            unregisterOptions: vi.fn().mockResolvedValue(undefined),
            overrideFeatureFlags: vi.fn(),
            debug: vi.fn(),
            setPersistedProperty: vi.fn(),
            on: vi.fn(() => () => {}),
            logger: { info: vi.fn() },
        }
        createdClients.push(client)
        return client
    })
    return { mockPostHogConstructor, createdClients }
})

vi.mock('posthog-node', () => ({
    PostHog: mockPostHogConstructor,
}))

import { getServerPostHog, shutdownPostHog } from '../src/server-entry'
import {
    getServerPostHog as getEdgeServerPostHog,
    shutdownPostHog as shutdownEdgePostHog,
} from '../src/server-entry.edge'
import {
    getServerPostHog as getBrowserServerPostHog,
    shutdownPostHog as shutdownBrowserPostHog,
} from '../src/server-entry.browser'
import { registerPostHog } from '../src/server/register'
import { getOrCreatePostHogClient, shutdownCachedPostHogClients } from '../src/server/clientCache'
import { resetNodeClientCache } from '../src/server/clientCache.node'
import { resetEdgeClientCache } from '../src/server/clientCache.edge'

describe('@posthog/next/server (Node entry)', () => {
    const originalEnv = process.env

    beforeEach(async () => {
        await resetNodeClientCache()
        await resetEdgeClientCache()
        vi.clearAllMocks()
        createdClients.length = 0
        process.env = { ...originalEnv }
        process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN = 'phc_env_token'
        delete process.env.NEXT_PUBLIC_POSTHOG_KEY
        delete process.env.NEXT_PUBLIC_POSTHOG_HOST
        process.env.NEXT_RUNTIME = 'nodejs'
    })

    afterEach(async () => {
        await resetNodeClientCache()
        await resetEdgeClientCache()
    })

    afterAll(() => {
        process.env = originalEnv
    })

    it('resolves projectToken from explicit option, deprecated apiKey, and env vars', async () => {
        await getServerPostHog({ projectToken: 'phc_explicit', apiKey: 'phc_legacy' })
        expect(mockPostHogConstructor).toHaveBeenLastCalledWith(
            'phc_explicit',
            expect.objectContaining({ host: 'https://us.i.posthog.com' })
        )

        await shutdownPostHog()
        await getServerPostHog({ apiKey: 'phc_legacy_only' })
        expect(mockPostHogConstructor).toHaveBeenLastCalledWith(
            'phc_legacy_only',
            expect.objectContaining({ host: 'https://us.i.posthog.com' })
        )

        await shutdownPostHog()
        await getServerPostHog()
        expect(mockPostHogConstructor).toHaveBeenLastCalledWith(
            'phc_env_token',
            expect.objectContaining({ host: 'https://us.i.posthog.com' })
        )

        await shutdownPostHog()
        delete process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN
        process.env.NEXT_PUBLIC_POSTHOG_KEY = 'phc_legacy_env'
        await getServerPostHog()
        expect(mockPostHogConstructor).toHaveBeenLastCalledWith(
            'phc_legacy_env',
            expect.objectContaining({ host: 'https://us.i.posthog.com' })
        )
    })

    it('resolves host precedence: options.host > serverOptions.host > NEXT_PUBLIC_POSTHOG_HOST > default', async () => {
        process.env.NEXT_PUBLIC_POSTHOG_HOST = 'https://env.posthog.com'

        await getServerPostHog({
            host: 'https://explicit.posthog.com',
            serverOptions: { host: 'https://server-opt.posthog.com', flushAt: 5 },
        })
        expect(mockPostHogConstructor).toHaveBeenLastCalledWith(
            'phc_env_token',
            expect.objectContaining({
                host: 'https://explicit.posthog.com',
                flushAt: 5,
            })
        )

        await shutdownPostHog()
        await getServerPostHog({
            host: '   ',
            serverOptions: { host: 'https://server-opt.posthog.com' },
        })
        expect(mockPostHogConstructor).toHaveBeenLastCalledWith(
            'phc_env_token',
            expect.objectContaining({ host: 'https://server-opt.posthog.com' })
        )

        await shutdownPostHog()
        await getServerPostHog({ serverOptions: { host: '   ' } })
        expect(mockPostHogConstructor).toHaveBeenLastCalledWith(
            'phc_env_token',
            expect.objectContaining({ host: 'https://env.posthog.com' })
        )

        await shutdownPostHog()
        delete process.env.NEXT_PUBLIC_POSTHOG_HOST
        await getServerPostHog()
        expect(mockPostHogConstructor).toHaveBeenLastCalledWith(
            'phc_env_token',
            expect.objectContaining({ host: 'https://us.i.posthog.com' })
        )
    })

    it('warns and returns a guarded client when no project token is configured', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        delete process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN

        try {
            const client = await getServerPostHog()
            expect(mockPostHogConstructor).toHaveBeenCalledWith(
                '',
                expect.objectContaining({ host: 'https://us.i.posthog.com' })
            )
            expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('projectToken is required'))
            client.capture({ distinctId: 'build', event: 'build_event' })
            expect(createdClients[0].capture).toHaveBeenCalledTimes(1)
        } finally {
            warnSpy.mockRestore()
        }
    })

    it('reuses the privacy-aware cached client initialized by registerPostHog without warning', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const beforeSend = vi.fn((event) => event)

        try {
            await registerPostHog({
                serverOptions: {
                    privacyMode: true,
                    beforeSend,
                    secretKey: 'phs_test_secret',
                },
            })

            const first = await getServerPostHog()
            const second = await getServerPostHog()

            expect(mockPostHogConstructor).toHaveBeenCalledTimes(1)
            expect(warnSpy).not.toHaveBeenCalled()

            first.capture({ distinctId: 'cron', event: 'job_one' })
            second.capture({ distinctId: 'cron', event: 'job_two' })
            expect(createdClients[0].capture).toHaveBeenCalledTimes(2)
        } finally {
            warnSpy.mockRestore()
        }
    })

    it('fails closed into a separate client when stricter privacy options are requested after a bare client', async () => {
        const bare = await getServerPostHog()
        const strict = await getServerPostHog({ serverOptions: { privacyMode: true } })

        expect(mockPostHogConstructor).toHaveBeenCalledTimes(2)
        bare.capture({ distinctId: 'u1', event: 'e1' })
        strict.capture({ distinctId: 'u2', event: 'e2' })

        expect(createdClients[0].capture).toHaveBeenCalledTimes(1)
        expect(createdClients[1].capture).toHaveBeenCalledTimes(1)
    })

    it('guards singleton mutators on the returned client and points shutdown() to shutdownPostHog()', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

        try {
            const posthog = await getServerPostHog()
            const underlying = createdClients[0]

            await posthog.shutdown()
            expect(underlying.shutdown).not.toHaveBeenCalled()
            expect(warnSpy).toHaveBeenLastCalledWith(expect.stringContaining('shutdownPostHog()'))
            expect(warnSpy).toHaveBeenLastCalledWith(expect.stringContaining('"flush()"'))

            await posthog.optOut()
            await posthog.optIn()
            await posthog.disable()
            await posthog.enable()
            await posthog.register({ env: 'test' })
            await posthog.unregister('env')
            await posthog.registerOptions({ disableGeoip: true })
            await posthog.unregisterOptions('disableGeoip')
            posthog.overrideFeatureFlags({ flag: true })
            posthog.debug(true)
            posthog.setPersistedProperty('k' as never, 'v')
            const unsub = posthog.on('error', () => {})
            expect(typeof unsub).toBe('function')
            unsub()

            expect(underlying.optOut).not.toHaveBeenCalled()
            expect(underlying.optIn).not.toHaveBeenCalled()
            expect(underlying.disable).not.toHaveBeenCalled()
            expect(underlying.enable).not.toHaveBeenCalled()
            expect(underlying.register).not.toHaveBeenCalled()
            expect(underlying.unregister).not.toHaveBeenCalled()
            expect(underlying.registerOptions).not.toHaveBeenCalled()
            expect(underlying.unregisterOptions).not.toHaveBeenCalled()
            expect(underlying.overrideFeatureFlags).not.toHaveBeenCalled()
            expect(underlying.debug).not.toHaveBeenCalled()
            expect(underlying.setPersistedProperty).not.toHaveBeenCalled()
            expect(underlying.on).not.toHaveBeenCalled()

            // Non-mutator calls still delegate to the underlying client.
            posthog.capture({ distinctId: 'job', event: 'ran' })
            await posthog.captureImmediate({ distinctId: 'job', event: 'ran_now' })
            await posthog.flush()
            posthog.logger.info('hello')
            expect(underlying.capture).toHaveBeenCalledTimes(1)
            expect(underlying.captureImmediate).toHaveBeenCalledTimes(1)
            expect(underlying.flush).toHaveBeenCalledTimes(1)
            expect(underlying.logger.info).toHaveBeenCalledWith('hello')
        } finally {
            warnSpy.mockRestore()
        }
    })

    it('shutdownPostHog() drains and evicts all cached clients and allows clean recreation', async () => {
        await getServerPostHog()
        await getServerPostHog({ serverOptions: { privacyMode: true } })
        expect(createdClients).toHaveLength(2)

        await shutdownPostHog(5000)

        expect(createdClients[0].shutdown).toHaveBeenCalledWith(5000)
        expect(createdClients[1].shutdown).toHaveBeenCalledWith(5000)

        // Idempotent when called again on an empty cache.
        await shutdownPostHog()
        expect(createdClients[0].shutdown).toHaveBeenCalledTimes(1)
        expect(createdClients[1].shutdown).toHaveBeenCalledTimes(1)

        // Subsequent call creates a brand-new client.
        await getServerPostHog()
        expect(createdClients).toHaveLength(3)
    })

    it('shutdownPostHog() waits for concurrent shutdowns without double-shutting down the client', async () => {
        let resolveShutdown!: () => void
        const shutdownPromise = new Promise<void>((resolve) => {
            resolveShutdown = resolve
        })

        await getServerPostHog()
        createdClients[0].shutdown.mockImplementationOnce(() => shutdownPromise)

        let secondResolved = false
        const firstCall = shutdownPostHog(2000)
        const secondCall = shutdownPostHog(2000).then(() => {
            secondResolved = true
        })

        await Promise.resolve()
        await Promise.resolve()
        expect(secondResolved).toBe(false)
        expect(createdClients[0].shutdown).toHaveBeenCalledTimes(1)

        resolveShutdown()
        await Promise.all([firstCall, secondCall])
        expect(secondResolved).toBe(true)
        expect(createdClients[0].shutdown).toHaveBeenCalledTimes(1)
    })

    it('shutdownCachedPostHogClients() awaits and shuts down an in-flight cold-start client', async () => {
        let resolveClient!: (client: { shutdown: ReturnType<typeof vi.fn> }) => void
        const pendingClientPromise = new Promise<{ shutdown: ReturnType<typeof vi.fn> }>((resolve) => {
            resolveClient = resolve
        })
        const shutdownFn = vi.fn().mockResolvedValue(undefined)
        const customCache = new Map<
            string,
            Promise<{ shutdown: ReturnType<typeof vi.fn> }> | { shutdown: ReturnType<typeof vi.fn> }
        >([['phc_inflight:https://us.i.posthog.com', pendingClientPromise]])

        let shutdownDone = false
        const shutdownCall = shutdownCachedPostHogClients(customCache, 1234).then(() => {
            shutdownDone = true
        })

        expect(customCache.size).toBe(0)
        await Promise.resolve()
        expect(shutdownDone).toBe(false)

        resolveClient({ shutdown: shutdownFn })
        await shutdownCall

        expect(shutdownDone).toBe(true)
        expect(shutdownFn).toHaveBeenCalledWith(1234)
    })

    it('shutdownPostHog() logs and absorbs client.shutdown() errors and rejected pending init', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

        try {
            await getServerPostHog()
            createdClients[0].shutdown.mockRejectedValueOnce(new Error('network down'))

            await expect(shutdownPostHog()).resolves.toBeUndefined()
            expect(warnSpy).toHaveBeenCalledWith(
                '[PostHog Next.js] Failed to shut down PostHog client:',
                expect.any(Error)
            )

            // Rejected pending cache entry is also absorbed cleanly.
            const customCache = new Map<string, Promise<{ shutdown: () => Promise<void> }>>()
            const rejecting = Promise.reject(new Error('boom'))
            rejecting.catch(() => {})
            customCache.set('phc_err:https://us.i.posthog.com', rejecting)
            await expect(shutdownCachedPostHogClients(customCache)).resolves.toBeUndefined()
        } finally {
            warnSpy.mockRestore()
        }
    })

    it('clears cache warning metadata on shutdown so recreated clients warn fresh', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const customCache = new Map<
            string,
            Promise<{ shutdown: () => Promise<void> }> | { shutdown: () => Promise<void> }
        >()
        const FakeCtor = vi.fn(() => ({ shutdown: vi.fn().mockResolvedValue(undefined) })) as unknown as new (
            projectToken: string,
            options?: { host?: string; flushAt?: number }
        ) => { shutdown: () => Promise<void> }

        try {
            await getOrCreatePostHogClient(customCache, FakeCtor, 'phc_meta', { host: 'https://meta.test.com' })
            await getOrCreatePostHogClient(customCache, FakeCtor, 'phc_meta', {
                host: 'https://meta.test.com',
                flushAt: 5,
            })
            expect(warnSpy).toHaveBeenCalledTimes(1)

            await shutdownCachedPostHogClients(customCache)

            await getOrCreatePostHogClient(customCache, FakeCtor, 'phc_meta', { host: 'https://meta.test.com' })
            await getOrCreatePostHogClient(customCache, FakeCtor, 'phc_meta', {
                host: 'https://meta.test.com',
                flushAt: 5,
            })
            expect(warnSpy).toHaveBeenCalledTimes(2)
        } finally {
            warnSpy.mockRestore()
        }
    })

    it('retains startup privacy baselines for bare callers running during or after shutdownPostHog()', async () => {
        const redactor = vi.fn((event) => event)
        const customFetch = vi.fn()
        let resolveShutdown!: () => void
        const shutdownPromise = new Promise<void>((resolve) => {
            resolveShutdown = resolve
        })

        await registerPostHog({
            serverOptions: {
                beforeSend: redactor,
                privacyMode: true,
                disabled: true,
                defaultOptIn: false,
                enableLocalEvaluation: false,
                fetch: customFetch as never,
            },
        })
        createdClients[0].shutdown.mockImplementationOnce(() => shutdownPromise)

        // Start shutdown (evicts synchronously while awaiting client.shutdown()).
        const pendingShutdown = shutdownPostHog()

        // Bare caller arriving DURING shutdown must still inherit startup protections.
        await getServerPostHog()
        expect(mockPostHogConstructor).toHaveBeenCalledTimes(2)
        expect(mockPostHogConstructor).toHaveBeenLastCalledWith(
            'phc_env_token',
            expect.objectContaining({
                beforeSend: [redactor],
                privacyMode: true,
                disabled: true,
                defaultOptIn: false,
                enableLocalEvaluation: false,
                fetch: customFetch,
            })
        )

        resolveShutdown()
        await pendingShutdown

        // Shut down again and verify a bare caller AFTER shutdown also inherits startup protections.
        await shutdownPostHog()
        await getServerPostHog()
        expect(mockPostHogConstructor).toHaveBeenCalledTimes(3)
        expect(mockPostHogConstructor).toHaveBeenLastCalledWith(
            'phc_env_token',
            expect.objectContaining({
                beforeSend: [redactor],
                privacyMode: true,
                disabled: true,
                defaultOptIn: false,
                enableLocalEvaluation: false,
                fetch: customFetch,
            })
        )
    })
})

describe('@posthog/next/server (Edge entry)', () => {
    const originalEnv = process.env

    beforeEach(async () => {
        await resetEdgeClientCache()
        vi.clearAllMocks()
        createdClients.length = 0
        process.env = { ...originalEnv }
        process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN = 'phc_edge_token'
        delete process.env.NEXT_PUBLIC_POSTHOG_HOST
    })

    afterEach(async () => {
        await resetEdgeClientCache()
    })

    afterAll(() => {
        process.env = originalEnv
    })

    it('caches and reuses the Edge client across calls and shuts it down cleanly', async () => {
        const first = await getEdgeServerPostHog({ serverOptions: { privacyMode: true } })
        const second = await getEdgeServerPostHog({ serverOptions: { privacyMode: true } })

        expect(mockPostHogConstructor).toHaveBeenCalledTimes(1)
        first.capture({ distinctId: 'edge_1', event: 'ping' })
        second.capture({ distinctId: 'edge_2', event: 'pong' })
        expect(createdClients[0].capture).toHaveBeenCalledTimes(2)

        await shutdownEdgePostHog(1500)
        expect(createdClients[0].shutdown).toHaveBeenCalledWith(1500)
    })

    it('shares the Edge client cache across separate module copies via globalThis', async () => {
        vi.resetModules()
        const firstMod = await import('../src/server-entry.edge')
        vi.resetModules()
        const secondMod = await import('../src/server-entry.edge')

        expect(secondMod).not.toBe(firstMod)

        await firstMod.getServerPostHog({ projectToken: 'phc_edge_shared' })
        await secondMod.getServerPostHog({ projectToken: 'phc_edge_shared' })
        expect(mockPostHogConstructor).toHaveBeenCalledTimes(1)

        await secondMod.shutdownPostHog()
        expect(createdClients[0].shutdown).toHaveBeenCalledTimes(1)
    })
})

describe('@posthog/next/server (Browser entry)', () => {
    it('rejects with clear runtime errors when called in the browser', async () => {
        await expect(getBrowserServerPostHog()).rejects.toThrow(/can only be used in server runtimes/i)
        await expect(shutdownBrowserPostHog()).rejects.toThrow(/can only be used in server runtimes/i)
    })
})
