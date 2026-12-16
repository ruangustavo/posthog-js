vi.mock('server-only', () => ({}))

const { mockPostHogConstructor } = vi.hoisted(() => ({
    mockPostHogConstructor: vi.fn(() => ({})),
}))

vi.mock('posthog-node', () => ({
    PostHog: mockPostHogConstructor,
}))

async function loadTwoModuleCopies() {
    vi.resetModules()
    const first = await import('../src/server/clientCache.node')
    vi.resetModules()
    const second = await import('../src/server/clientCache.node')
    return { first, second }
}

describe('clientCache.node cache sharing', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        vi.resetModules()
    })

    // With default Next.js bundling, instrumentation and App Router handlers load
    // their own copy of this module (separate webpack layers). Without a shared
    // cache, each copy creates its own PostHog client for the same key, so the
    // OTel span processor (reading one client's context) and withPostHogContext
    // (writing another's) can disagree about the current request context.
    it.each([
        ['the first copy created the client', 'first', 'second', 'phc_test_a'],
        ['the second copy created the client', 'second', 'first', 'phc_test_b'],
    ] as const)('reuses the client across module copies when %s', async (_, creator, reader, projectToken) => {
        const copies = await loadTwoModuleCopies()
        expect(copies.second).not.toBe(copies.first)

        const created = await copies[creator].getOrCreateNodeClient(projectToken, { host: 'https://test.com' })
        const read = await copies[reader].getOrCreateNodeClient(projectToken, { host: 'https://test.com' })

        expect(read).toBe(created)
        expect(mockPostHogConstructor).toHaveBeenCalledTimes(1)
    })

    it('deduplicates concurrent cold-start client creation for the same key', async () => {
        const { getOrCreateNodeClient } = await import('../src/server/clientCache.node')
        const clients = await Promise.all(
            Array.from({ length: 10 }, () =>
                getOrCreateNodeClient('phc_concurrent_key', { host: 'https://concurrent.test.com' })
            )
        )

        expect(mockPostHogConstructor).toHaveBeenCalledTimes(1)
        for (const client of clients) {
            expect(client).toBe(clients[0])
        }
    })

    it('evicts a rejected pending promise so subsequent callers can retry and succeed', async () => {
        const { getOrCreateNodeClient } = await import('../src/server/clientCache.node')
        const initError = new Error('constructor failed')
        mockPostHogConstructor.mockImplementationOnce(() => {
            throw initError
        })

        const results = await Promise.allSettled([
            getOrCreateNodeClient('phc_retry_key', { host: 'https://retry.test.com' }),
            getOrCreateNodeClient('phc_retry_key', { host: 'https://retry.test.com' }),
        ])

        expect(results).toEqual([
            { status: 'rejected', reason: initError },
            { status: 'rejected', reason: initError },
        ])
        expect(mockPostHogConstructor).toHaveBeenCalledTimes(1)

        const recovered = { id: 'recovered' }
        mockPostHogConstructor.mockImplementationOnce(() => recovered)

        const client = await getOrCreateNodeClient('phc_retry_key', { host: 'https://retry.test.com' })
        expect(client).toBe(recovered)
        expect(mockPostHogConstructor).toHaveBeenCalledTimes(2)
    })

    it('emits zero warnings for concurrent cold-start callers with differing options when constructor throws', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const initError = new Error('cold-start constructor failed')
        mockPostHogConstructor.mockImplementationOnce(() => {
            throw initError
        })

        try {
            const { getOrCreateNodeClient } = await import('../src/server/clientCache.node')

            const results = await Promise.allSettled([
                getOrCreateNodeClient('phc_concurrent_fail_key', { host: 'https://fail.test.com', flushAt: 1 }),
                getOrCreateNodeClient('phc_concurrent_fail_key', { host: 'https://fail.test.com', flushAt: 5 }),
            ])

            expect(results).toEqual([
                { status: 'rejected', reason: initError },
                { status: 'rejected', reason: initError },
            ])
            expect(warnSpy).not.toHaveBeenCalled()
        } finally {
            warnSpy.mockRestore()
        }
    })

    it('warns on enableExceptionAutocapture mismatch for direct getOrCreateNodeClient callers', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

        try {
            const { getOrCreateNodeClient } = await import('../src/server/clientCache.node')

            await getOrCreateNodeClient('phc_autocapture_mismatch', {
                host: 'https://autocapture.test.com',
                enableExceptionAutocapture: true,
            })

            await getOrCreateNodeClient('phc_autocapture_mismatch', {
                host: 'https://autocapture.test.com',
                enableExceptionAutocapture: false,
            })

            expect(warnSpy).toHaveBeenCalledTimes(1)
            expect(String(warnSpy.mock.calls[0]?.[0] ?? '')).toContain('enableExceptionAutocapture')
        } finally {
            warnSpy.mockRestore()
        }
    })

    it('warns once across module copies with ignored option names and never logs option values', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const secretValue = 'phs_super_secret_value_12345'
        const firstBeforeSend = vi.fn((event) => event)
        const secondBeforeSend = vi.fn((event) => event)

        try {
            const { first, second } = await loadTwoModuleCopies()
            await first.getOrCreateNodeClient('phc_warn_options', {
                host: 'https://warn.test.com',
                enableExceptionAutocapture: true,
                beforeSend: firstBeforeSend,
            })

            await second.getOrCreateNodeClient('phc_warn_options', {
                host: 'https://warn.test.com',
                secretKey: secretValue,
                beforeSend: secondBeforeSend,
                flushAt: 5,
            })

            // Repeated call with the same mismatched option keys deduplicates the warning.
            await second.getOrCreateNodeClient('phc_warn_options', {
                host: 'https://warn.test.com',
                secretKey: secretValue,
                beforeSend: secondBeforeSend,
                flushAt: 5,
            })

            expect(warnSpy).toHaveBeenCalledTimes(1)
            const message = String(warnSpy.mock.calls[0]?.[0] ?? '')
            expect(message).toContain('beforeSend, flushAt, secretKey')
            expect(message).toContain('createRegister({ serverOptions })')
            expect(message).not.toContain(secretValue)
        } finally {
            warnSpy.mockRestore()
        }
    })

    it('does not warn for equivalent options including structurally equal objects and arrays', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const beforeSend = vi.fn((event) => event)

        try {
            const { getOrCreateNodeClient } = await import('../src/server/clientCache.node')
            await getOrCreateNodeClient('phc_equal_options', {
                host: 'https://equal.test.com',
                flushAt: 10,
                privacyMode: true,
                beforeSend,
                customHeaders: { 'X-App': 'web', 'X-Env': 'prod' },
                enableExceptionAutocapture: true,
            })

            await getOrCreateNodeClient('phc_equal_options', {
                host: 'https://equal.test.com',
                flushAt: 10,
                privacyMode: true,
                beforeSend,
                customHeaders: { 'X-Env': 'prod', 'X-App': 'web' },
            })

            await getOrCreateNodeClient('phc_equal_options', {
                host: 'https://equal.test.com',
            })

            expect(warnSpy).not.toHaveBeenCalled()
        } finally {
            warnSpy.mockRestore()
        }
    })

    it('skips warning when cache entry was populated externally without initialOptions metadata', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const { getOrCreatePostHogClient } = await import('../src/server/clientCache')

        try {
            const manualClient = { id: 'manual' }
            const customCache = new Map<string, Promise<typeof manualClient> | typeof manualClient>([
                ['phc_manual:https://manual.test.com', manualClient],
            ])

            const result = await getOrCreatePostHogClient(
                customCache,
                mockPostHogConstructor as unknown as new (
                    projectToken: string,
                    options?: { host?: string; flushAt?: number }
                ) => typeof manualClient,
                'phc_manual',
                { host: 'https://manual.test.com', flushAt: 5 }
            )

            expect(result).toBe(manualClient)
            expect(warnSpy).not.toHaveBeenCalled()
        } finally {
            warnSpy.mockRestore()
        }
    })

    it('warns again if a cache key is evicted and re-created', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const { getOrCreatePostHogClient } = await import('../src/server/clientCache')

        try {
            type FakeClient = { id: string }
            const customCache = new Map<string, Promise<FakeClient> | FakeClient>()
            const FakeCtor = vi.fn(() => ({ id: 'client' })) as unknown as new (
                projectToken: string,
                options?: { host?: string; flushAt?: number }
            ) => FakeClient

            await getOrCreatePostHogClient(customCache, FakeCtor, 'phc_evict', { host: 'https://evict.test.com' })
            await getOrCreatePostHogClient(customCache, FakeCtor, 'phc_evict', {
                host: 'https://evict.test.com',
                flushAt: 5,
            })
            expect(warnSpy).toHaveBeenCalledTimes(1)

            customCache.delete('phc_evict:https://evict.test.com')
            await getOrCreatePostHogClient(customCache, FakeCtor, 'phc_evict', { host: 'https://evict.test.com' })
            await getOrCreatePostHogClient(customCache, FakeCtor, 'phc_evict', {
                host: 'https://evict.test.com',
                flushAt: 5,
            })
            expect(warnSpy).toHaveBeenCalledTimes(2)
        } finally {
            warnSpy.mockRestore()
        }
    })

    describe('one-way privacy-aware client cache lookup', () => {
        it('(a) Sentry style: boot config with beforeSend + privacyMode is reused by bare callers without warning', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
            const beforeSend = vi.fn((event) => event)

            try {
                const { getOrCreateNodeClient } = await import('../src/server/clientCache.node')
                const bootClient = await getOrCreateNodeClient('phc_privacy_sentry', {
                    host: 'https://privacy-sentry.test.com',
                    beforeSend,
                    privacyMode: true,
                })

                const bareClient = await getOrCreateNodeClient('phc_privacy_sentry', {
                    host: 'https://privacy-sentry.test.com',
                })
                const subsetClient = await getOrCreateNodeClient('phc_privacy_sentry', {
                    host: 'https://privacy-sentry.test.com',
                    privacyMode: true,
                })

                expect(bareClient).toBe(bootClient)
                expect(subsetClient).toBe(bootClient)
                expect(mockPostHogConstructor).toHaveBeenCalledTimes(1)
                expect(warnSpy).not.toHaveBeenCalled()

                // Attempting to downgrade privacyMode still reuses the stricter client and warns once.
                const downgradeAttempt = await getOrCreateNodeClient('phc_privacy_sentry', {
                    host: 'https://privacy-sentry.test.com',
                    privacyMode: false,
                })
                expect(downgradeAttempt).toBe(bootClient)
                expect(mockPostHogConstructor).toHaveBeenCalledTimes(1)
                expect(warnSpy).toHaveBeenCalledTimes(1)
                expect(String(warnSpy.mock.calls[0]?.[0] ?? '')).toContain('privacyMode')
            } finally {
                warnSpy.mockRestore()
            }
        })

        it('(b) Shared config: differing beforeSend function references share one client via presence flag', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
            const fn1 = vi.fn((event) => event)
            const fn2 = vi.fn((event) => event)

            try {
                const { getOrCreateNodeClient } = await import('../src/server/clientCache.node')
                const firstClient = await getOrCreateNodeClient('phc_privacy_shared_bs', {
                    host: 'https://privacy-shared-bs.test.com',
                    beforeSend: fn1,
                })
                const secondClient = await getOrCreateNodeClient('phc_privacy_shared_bs', {
                    host: 'https://privacy-shared-bs.test.com',
                    beforeSend: fn2,
                })
                const arrayClient = await getOrCreateNodeClient('phc_privacy_shared_bs', {
                    host: 'https://privacy-shared-bs.test.com',
                    beforeSend: [fn2],
                })

                expect(secondClient).toBe(firstClient)
                expect(arrayClient).toBe(firstClient)
                expect(mockPostHogConstructor).toHaveBeenCalledTimes(1)
                expect(warnSpy).toHaveBeenCalledTimes(1)
                expect(String(warnSpy.mock.calls[0]?.[0] ?? '')).toContain('beforeSend')
            } finally {
                warnSpy.mockRestore()
            }
        })

        it('(c) Zero config: bare initializers share one client without warning', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

            try {
                const { getOrCreateNodeClient } = await import('../src/server/clientCache.node')
                const firstClient = await getOrCreateNodeClient('phc_privacy_zero', {
                    host: 'https://privacy-zero.test.com',
                })
                const secondClient = await getOrCreateNodeClient('phc_privacy_zero', {
                    host: 'https://privacy-zero.test.com',
                })
                // Empty beforeSend array does not require the 'b' flag.
                const emptyArrayClient = await getOrCreateNodeClient('phc_privacy_zero', {
                    host: 'https://privacy-zero.test.com',
                    beforeSend: [],
                })

                expect(secondClient).toBe(firstClient)
                expect(emptyArrayClient).toBe(firstClient)
                expect(mockPostHogConstructor).toHaveBeenCalledTimes(1)
                expect(warnSpy).toHaveBeenCalledTimes(1)
                expect(String(warnSpy.mock.calls[0]?.[0] ?? '')).toContain('beforeSend')
            } finally {
                warnSpy.mockRestore()
            }
        })

        it('(d) Accidental mismatch (fail-closed): stricter privacy options never reuse a bare client', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
            const beforeSend = vi.fn((event) => event)

            try {
                const { getOrCreateNodeClient } = await import('../src/server/clientCache.node')
                const bareClient = await getOrCreateNodeClient('phc_privacy_fail_closed', {
                    host: 'https://privacy-fail-closed.test.com',
                })

                const beforeSendClient = await getOrCreateNodeClient('phc_privacy_fail_closed', {
                    host: 'https://privacy-fail-closed.test.com',
                    beforeSend,
                })
                const privacyModeClient = await getOrCreateNodeClient('phc_privacy_fail_closed', {
                    host: 'https://privacy-fail-closed.test.com',
                    privacyMode: true,
                })
                const disabledClient = await getOrCreateNodeClient('phc_privacy_fail_closed', {
                    host: 'https://privacy-fail-closed.test.com',
                    disabled: true,
                })
                const allStrictClient = await getOrCreateNodeClient('phc_privacy_fail_closed', {
                    host: 'https://privacy-fail-closed.test.com',
                    beforeSend: [beforeSend],
                    privacyMode: true,
                    disabled: true,
                })

                expect(beforeSendClient).not.toBe(bareClient)
                expect(privacyModeClient).not.toBe(bareClient)
                expect(disabledClient).not.toBe(bareClient)
                expect(allStrictClient).not.toBe(bareClient)
                expect(allStrictClient).not.toBe(beforeSendClient)
                expect(mockPostHogConstructor).toHaveBeenCalledTimes(5)
                expect(warnSpy).not.toHaveBeenCalled()

                // A later caller with { beforeSend, privacyMode } reuses the allStrictClient superset.
                const reusedSuperset = await getOrCreateNodeClient('phc_privacy_fail_closed', {
                    host: 'https://privacy-fail-closed.test.com',
                    beforeSend: [beforeSend],
                    privacyMode: true,
                })
                expect(reusedSuperset).toBe(allStrictClient)
                expect(mockPostHogConstructor).toHaveBeenCalledTimes(5)

                // Deprecated before_send alias also fails closed and shares the 'b' flag with beforeSend.
                const aliasClient = await getOrCreateNodeClient('phc_privacy_fail_closed', {
                    host: 'https://privacy-fail-closed.test.com',
                    before_send: beforeSend,
                })
                expect(aliasClient).toBe(beforeSendClient)
                expect(mockPostHogConstructor).toHaveBeenCalledTimes(5)

                const freshBare = await getOrCreateNodeClient('phc_privacy_alias', {
                    host: 'https://privacy-alias.test.com',
                })
                const aliasFailClosed = await getOrCreateNodeClient('phc_privacy_alias', {
                    host: 'https://privacy-alias.test.com',
                    before_send: beforeSend,
                })
                expect(aliasFailClosed).not.toBe(freshBare)
                expect(mockPostHogConstructor).toHaveBeenCalledTimes(7)
            } finally {
                warnSpy.mockRestore()
            }
        })

        it('(e) carries startup protections into a client created for another privacy profile', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
            const scrub = vi.fn((event) => event)
            const downstreamScrub = vi.fn((event) => event)

            try {
                const { getOrCreateNodeClient } = await import('../src/server/clientCache.node')
                const bootClient = await getOrCreateNodeClient('phc_privacy_inherit', {
                    host: 'https://privacy-inherit.test.com',
                    beforeSend: scrub,
                })
                const privacyModeClient = await getOrCreateNodeClient('phc_privacy_inherit', {
                    host: 'https://privacy-inherit.test.com',
                    privacyMode: true,
                })

                expect(privacyModeClient).not.toBe(bootClient)
                expect(mockPostHogConstructor).toHaveBeenCalledTimes(2)
                expect(mockPostHogConstructor).toHaveBeenLastCalledWith(
                    'phc_privacy_inherit',
                    expect.objectContaining({ beforeSend: [scrub], privacyMode: true })
                )

                const disabledBoot = await getOrCreateNodeClient('phc_privacy_inherit_disabled', {
                    host: 'https://privacy-inherit-disabled.test.com',
                    disabled: true,
                })
                const beforeSendClient = await getOrCreateNodeClient('phc_privacy_inherit_disabled', {
                    host: 'https://privacy-inherit-disabled.test.com',
                    before_send: downstreamScrub,
                })

                expect(beforeSendClient).not.toBe(disabledBoot)
                expect(mockPostHogConstructor).toHaveBeenCalledTimes(4)
                expect(mockPostHogConstructor).toHaveBeenLastCalledWith(
                    'phc_privacy_inherit_disabled',
                    expect.not.objectContaining({ before_send: expect.anything() })
                )
                expect(mockPostHogConstructor).toHaveBeenLastCalledWith(
                    'phc_privacy_inherit_disabled',
                    expect.objectContaining({ beforeSend: [downstreamScrub], disabled: true })
                )

                // Later callers with the same requested profile reuse the derived client.
                const reused = await getOrCreateNodeClient('phc_privacy_inherit', {
                    host: 'https://privacy-inherit.test.com',
                    privacyMode: true,
                })
                expect(reused).toBe(privacyModeClient)
                expect(mockPostHogConstructor).toHaveBeenCalledTimes(4)

                // Startup defaultOptIn: false is reused by bare/downgrade callers, carried into derived clients
                // (even when downstream passes defaultOptIn: true), and fails closed when requested later.
                const optOutBoot = await getOrCreateNodeClient('phc_privacy_inherit_opt_out', {
                    host: 'https://privacy-inherit-opt-out.test.com',
                    defaultOptIn: false,
                })
                const bareReusedOptOut = await getOrCreateNodeClient('phc_privacy_inherit_opt_out', {
                    host: 'https://privacy-inherit-opt-out.test.com',
                })
                expect(bareReusedOptOut).toBe(optOutBoot)
                expect(warnSpy).not.toHaveBeenCalled()

                const downgradeReusedOptOut = await getOrCreateNodeClient('phc_privacy_inherit_opt_out', {
                    host: 'https://privacy-inherit-opt-out.test.com',
                    defaultOptIn: true,
                })
                expect(downgradeReusedOptOut).toBe(optOutBoot)
                expect(warnSpy).toHaveBeenCalledTimes(1)
                expect(String(warnSpy.mock.calls[0]?.[0] ?? '')).toContain('defaultOptIn')

                const optOutPlusPrivacy = await getOrCreateNodeClient('phc_privacy_inherit_opt_out', {
                    host: 'https://privacy-inherit-opt-out.test.com',
                    privacyMode: true,
                    defaultOptIn: true,
                })
                expect(optOutPlusPrivacy).not.toBe(optOutBoot)
                expect(mockPostHogConstructor).toHaveBeenCalledTimes(6)
                expect(mockPostHogConstructor).toHaveBeenLastCalledWith(
                    'phc_privacy_inherit_opt_out',
                    expect.objectContaining({ privacyMode: true, defaultOptIn: false })
                )

                const bareThenOptOutFirst = await getOrCreateNodeClient('phc_privacy_opt_out_fail_closed', {
                    host: 'https://privacy-opt-out-fail-closed.test.com',
                })
                const bareThenOptOutSecond = await getOrCreateNodeClient('phc_privacy_opt_out_fail_closed', {
                    host: 'https://privacy-opt-out-fail-closed.test.com',
                    defaultOptIn: false,
                })
                expect(bareThenOptOutSecond).not.toBe(bareThenOptOutFirst)
                expect(mockPostHogConstructor).toHaveBeenCalledTimes(8)
                expect(mockPostHogConstructor).toHaveBeenLastCalledWith(
                    'phc_privacy_opt_out_fail_closed',
                    expect.objectContaining({ defaultOptIn: false })
                )
            } finally {
                warnSpy.mockRestore()
            }
        })

        it('keeps warning deduplication isolated between baseKey and flagged keys upon eviction', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
            const { getOrCreatePostHogClient } = await import('../src/server/clientCache')

            try {
                type FakeClient = { id: number }
                let id = 0
                const customCache = new Map<string, Promise<FakeClient> | FakeClient>()
                const FakeCtor = vi.fn(() => ({ id: ++id })) as unknown as new (
                    projectToken: string,
                    options?: { host?: string; flushAt?: number; privacyMode?: boolean }
                ) => FakeClient

                await getOrCreatePostHogClient(customCache, FakeCtor, 'phc_iso', { host: 'https://iso.test.com' })
                await getOrCreatePostHogClient(customCache, FakeCtor, 'phc_iso', {
                    host: 'https://iso.test.com',
                    privacyMode: true,
                })
                await getOrCreatePostHogClient(customCache, FakeCtor, 'phc_iso', {
                    host: 'https://iso.test.com',
                    privacyMode: true,
                    flushAt: 5,
                })
                expect(warnSpy).toHaveBeenCalledTimes(1)

                // Evicting and recreating bare baseKey must not reset warnings on `${baseKey}\0p`.
                customCache.delete('phc_iso:https://iso.test.com')
                await getOrCreatePostHogClient(customCache, FakeCtor, 'phc_iso', { host: 'https://iso.test.com' })
                await getOrCreatePostHogClient(customCache, FakeCtor, 'phc_iso', {
                    host: 'https://iso.test.com',
                    privacyMode: true,
                    flushAt: 5,
                })
                expect(warnSpy).toHaveBeenCalledTimes(1)
            } finally {
                warnSpy.mockRestore()
            }
        })

        it('normalizes equivalent host spellings while keeping distinct path prefixes separate', async () => {
            const { getOrCreateNodeClient } = await import('../src/server/clientCache.node')
            const redactor = vi.fn((event) => event)

            const startup = await getOrCreateNodeClient('phc_host_norm', {
                host: 'https://HOST-NORM.TEST.COM:443/',
                beforeSend: redactor,
                defaultOptIn: false,
            })
            const bareNoSlash = await getOrCreateNodeClient('phc_host_norm', {
                host: 'https://host-norm.test.com',
            })
            expect(bareNoSlash).toBe(startup)
            expect(mockPostHogConstructor).toHaveBeenCalledTimes(1)

            // Trailing slash on a path prefix matches the same path without a trailing slash,
            // while a different path prefix stays isolated.
            const proxyAWithSlash = await getOrCreateNodeClient('phc_host_norm_path', {
                host: 'https://proxy.test.com/ingest/',
                privacyMode: true,
            })
            const proxyANoSlash = await getOrCreateNodeClient('phc_host_norm_path', {
                host: 'https://proxy.test.com/ingest',
            })
            const proxyB = await getOrCreateNodeClient('phc_host_norm_path', {
                host: 'https://proxy.test.com/other',
            })

            expect(proxyANoSlash).toBe(proxyAWithSlash)
            expect(proxyB).not.toBe(proxyAWithSlash)
            expect(mockPostHogConstructor).toHaveBeenCalledTimes(3)
        })

        it('carries baseline enableLocalEvaluation: false and custom fetch into derived privacy clients', async () => {
            const { getOrCreateNodeClient } = await import('../src/server/clientCache.node')
            const customFetch = vi.fn()

            const startup = await getOrCreateNodeClient('phc_egress_policy', {
                host: 'https://egress.test.com',
                enableLocalEvaluation: false,
                fetch: customFetch,
            })
            const derived = await getOrCreateNodeClient('phc_egress_policy', {
                host: 'https://egress.test.com',
                secretKey: 'phx_secret',
                privacyMode: true,
            })

            expect(derived).not.toBe(startup)
            expect(mockPostHogConstructor).toHaveBeenCalledTimes(2)
            expect(mockPostHogConstructor).toHaveBeenLastCalledWith(
                'phc_egress_policy',
                expect.objectContaining({
                    secretKey: 'phx_secret',
                    privacyMode: true,
                    enableLocalEvaluation: false,
                    fetch: customFetch,
                })
            )
        })

        it('enforces traces.beforeSpanSend fail-closed lookup, reuse, and baseline inheritance', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
            const startupSpanScrub = vi.fn((span) => span)
            const otherSpanScrub = vi.fn((span) => span)

            try {
                const { getOrCreateNodeClient } = await import('../src/server/clientCache.node')

                // 1. Bare startup client must not be reused when downstream requires traces.beforeSpanSend.
                const bareFirst = await getOrCreateNodeClient('phc_span_fail_closed', {
                    host: 'https://span-fail-closed.test.com',
                })
                const scrubbedClient = await getOrCreateNodeClient('phc_span_fail_closed', {
                    host: 'https://span-fail-closed.test.com',
                    traces: { serviceName: 'app', beforeSpanSend: startupSpanScrub },
                })
                expect(scrubbedClient).not.toBe(bareFirst)
                expect(mockPostHogConstructor).toHaveBeenCalledTimes(2)
                expect(warnSpy).not.toHaveBeenCalled()

                // Empty or falsy-only beforeSpanSend arrays do not require the span-scrubber flag.
                const emptyHooksClient = await getOrCreateNodeClient('phc_span_fail_closed', {
                    host: 'https://span-fail-closed.test.com',
                    traces: { serviceName: 'app', beforeSpanSend: [] },
                })
                const falsyHooksClient = await getOrCreateNodeClient('phc_span_fail_closed', {
                    host: 'https://span-fail-closed.test.com',
                    traces: { serviceName: 'app', beforeSpanSend: [false as unknown as typeof startupSpanScrub] },
                })
                expect(emptyHooksClient).toBe(bareFirst)
                expect(falsyHooksClient).toBe(bareFirst)
                expect(mockPostHogConstructor).toHaveBeenCalledTimes(2)
                warnSpy.mockClear()

                // 2. Startup client with traces.beforeSpanSend is reused by bare callers without warning,
                // and by downgrade / differing-hook callers with a warning.
                const bootScrubbed = await getOrCreateNodeClient('phc_span_boot', {
                    host: 'https://span-boot.test.com',
                    traces: { serviceName: 'boot-app', beforeSpanSend: startupSpanScrub },
                })
                const bareReused = await getOrCreateNodeClient('phc_span_boot', {
                    host: 'https://span-boot.test.com',
                })
                expect(bareReused).toBe(bootScrubbed)
                expect(warnSpy).not.toHaveBeenCalled()

                const downgradeAttempt = await getOrCreateNodeClient('phc_span_boot', {
                    host: 'https://span-boot.test.com',
                    traces: { serviceName: 'boot-app' },
                })
                expect(downgradeAttempt).toBe(bootScrubbed)
                expect(warnSpy).toHaveBeenCalledTimes(1)
                expect(String(warnSpy.mock.calls[0]?.[0] ?? '')).toContain('traces')

                const otherHookAttempt = await getOrCreateNodeClient('phc_span_boot', {
                    host: 'https://span-boot.test.com',
                    traces: { serviceName: 'boot-app', beforeSpanSend: [otherSpanScrub] },
                })
                expect(otherHookAttempt).toBe(bootScrubbed)
                expect(mockPostHogConstructor).toHaveBeenCalledTimes(3)

                // 3. Derived client with privacyMode + traces inherits startup beforeSpanSend;
                // derived client with privacyMode alone does NOT invent a traces config.
                const derivedWithoutTraces = await getOrCreateNodeClient('phc_span_boot', {
                    host: 'https://span-boot.test.com',
                    privacyMode: true,
                })
                expect(derivedWithoutTraces).not.toBe(bootScrubbed)
                expect(mockPostHogConstructor).toHaveBeenLastCalledWith(
                    'phc_span_boot',
                    expect.not.objectContaining({ traces: expect.anything() })
                )

                const derivedWithTraces = await getOrCreateNodeClient('phc_span_boot', {
                    host: 'https://span-boot.test.com',
                    privacyMode: true,
                    traces: { serviceName: 'boot-app', beforeSpanSend: otherSpanScrub },
                })
                expect(derivedWithTraces).not.toBe(bootScrubbed)
                expect(derivedWithTraces).not.toBe(derivedWithoutTraces)
                expect(mockPostHogConstructor).toHaveBeenLastCalledWith(
                    'phc_span_boot',
                    expect.objectContaining({
                        privacyMode: true,
                        traces: expect.objectContaining({
                            serviceName: 'boot-app',
                            beforeSpanSend: [startupSpanScrub, otherSpanScrub],
                        }),
                    })
                )

                // Derived client adding privacyMode + traces without beforeSpanSend still inherits startupSpanScrub.
                const derivedTracesNoScrub = await getOrCreateNodeClient('phc_span_inherit_only', {
                    host: 'https://span-inherit-only.test.com',
                    traces: { serviceName: 'app', beforeSpanSend: startupSpanScrub },
                })
                const derivedStrict = await getOrCreateNodeClient('phc_span_inherit_only', {
                    host: 'https://span-inherit-only.test.com',
                    privacyMode: true,
                    traces: { serviceName: 'app' },
                })
                expect(derivedStrict).not.toBe(derivedTracesNoScrub)
                expect(mockPostHogConstructor).toHaveBeenLastCalledWith(
                    'phc_span_inherit_only',
                    expect.objectContaining({
                        privacyMode: true,
                        traces: expect.objectContaining({
                            serviceName: 'app',
                            beforeSpanSend: [startupSpanScrub],
                        }),
                    })
                )

                // Plain-JS truthy non-object traces value on a derived client still inherits startup beforeSpanSend.
                const derivedTruthyTraces = await getOrCreateNodeClient('phc_span_truthy_js', {
                    host: 'https://span-truthy-js.test.com',
                    traces: { serviceName: 'app', beforeSpanSend: startupSpanScrub },
                })
                const derivedWithBoolTraces = await getOrCreateNodeClient('phc_span_truthy_js', {
                    host: 'https://span-truthy-js.test.com',
                    privacyMode: true,
                    traces: true as unknown as { serviceName?: string },
                })
                expect(derivedWithBoolTraces).not.toBe(derivedTruthyTraces)
                expect(mockPostHogConstructor).toHaveBeenLastCalledWith(
                    'phc_span_truthy_js',
                    expect.objectContaining({
                        privacyMode: true,
                        traces: expect.objectContaining({
                            beforeSpanSend: [startupSpanScrub],
                        }),
                    })
                )
            } finally {
                warnSpy.mockRestore()
            }
        })

        it('enforces logs.beforeSend and metrics.beforeSend fail-closed lookup and carries them into derived clients', async () => {
            const { getOrCreateNodeClient } = await import('../src/server/clientCache.node')
            const startupLogRedactor = vi.fn((record) => record)
            const startupMetricRedactor = vi.fn((metric) => metric)
            const spanScrubber = vi.fn((span) => span)
            const extraLogRedactor = vi.fn((record) => record)

            // 1. Bare startup client must not be reused when downstream requires logs/metrics beforeSend.
            const bare = await getOrCreateNodeClient('phc_signal_fail_closed', {
                host: 'https://signal-fail-closed.test.com',
            })
            const withLogFilter = await getOrCreateNodeClient('phc_signal_fail_closed', {
                host: 'https://signal-fail-closed.test.com',
                logs: { beforeSend: startupLogRedactor },
            })
            const withMetricFilter = await getOrCreateNodeClient('phc_signal_fail_closed', {
                host: 'https://signal-fail-closed.test.com',
                metrics: { beforeSend: startupMetricRedactor },
            })
            expect(withLogFilter).not.toBe(bare)
            expect(withMetricFilter).not.toBe(bare)
            expect(withMetricFilter).not.toBe(withLogFilter)

            // 2. Startup client with logs.beforeSend + metrics.beforeSend carries both into a derived
            // client that only adds traces.beforeSpanSend (even when logs/metrics are omitted).
            const startupProtected = await getOrCreateNodeClient('phc_signal_inherit', {
                host: 'https://signal-inherit.test.com',
                logs: { beforeSend: startupLogRedactor },
                metrics: { beforeSend: startupMetricRedactor },
            })
            const derivedWithSpanOnly = await getOrCreateNodeClient('phc_signal_inherit', {
                host: 'https://signal-inherit.test.com',
                traces: { serviceName: 'api', beforeSpanSend: spanScrubber },
            })
            expect(derivedWithSpanOnly).not.toBe(startupProtected)
            expect(mockPostHogConstructor).toHaveBeenLastCalledWith(
                'phc_signal_inherit',
                expect.objectContaining({
                    traces: expect.objectContaining({ beforeSpanSend: spanScrubber }),
                    logs: expect.objectContaining({ beforeSend: [startupLogRedactor] }),
                    metrics: expect.objectContaining({ beforeSend: [startupMetricRedactor] }),
                })
            )

            // 3. Derived client adding its own log filter composes startup + caller log filters.
            const derivedWithExtraLog = await getOrCreateNodeClient('phc_signal_inherit', {
                host: 'https://signal-inherit.test.com',
                privacyMode: true,
                logs: { beforeSend: extraLogRedactor },
            })
            expect(derivedWithExtraLog).not.toBe(startupProtected)
            expect(mockPostHogConstructor).toHaveBeenLastCalledWith(
                'phc_signal_inherit',
                expect.objectContaining({
                    privacyMode: true,
                    logs: expect.objectContaining({ beforeSend: [startupLogRedactor, extraLogRedactor] }),
                    metrics: expect.objectContaining({ beforeSend: [startupMetricRedactor] }),
                })
            )
        })

        it('retains startup traces.beforeSpanSend across shutdown even when a bare caller runs first', async () => {
            const { getOrCreateNodeClient, shutdownNodeClients, resetNodeClientCache } =
                await import('../src/server/clientCache.node')
            const startupSpanScrub = vi.fn((span) => span)

            try {
                await getOrCreateNodeClient('phc_span_shutdown', {
                    host: 'https://span-shutdown.test.com',
                    traces: { serviceName: 'app', beforeSpanSend: startupSpanScrub },
                })

                await shutdownNodeClients()

                // A bare caller after shutdown does not request traces, but must not mask or erase
                // the retained startup span redactor for subsequent traces callers.
                await getOrCreateNodeClient('phc_span_shutdown', {
                    host: 'https://span-shutdown.test.com',
                })

                await getOrCreateNodeClient('phc_span_shutdown', {
                    host: 'https://span-shutdown.test.com',
                    privacyMode: true,
                    traces: { serviceName: 'app' },
                })

                expect(mockPostHogConstructor).toHaveBeenLastCalledWith(
                    'phc_span_shutdown',
                    expect.objectContaining({
                        privacyMode: true,
                        traces: expect.objectContaining({
                            serviceName: 'app',
                            beforeSpanSend: [startupSpanScrub],
                        }),
                    })
                )
            } finally {
                await resetNodeClientCache()
            }
        })
    })
})
