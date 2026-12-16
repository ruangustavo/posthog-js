import { isArray, isFunction, isNull, isObject, isString, isUndefined } from '@posthog/core'

type WaitUntil = (promise: Promise<unknown>) => void

type CacheableTracesOptions = {
    beforeSpanSend?: unknown
}

type CacheableSignalFilterOptions = {
    beforeSend?: unknown
}

type CacheablePostHogOptions = {
    host?: string
    waitUntil?: WaitUntil
    beforeSend?: unknown
    before_send?: unknown
    traces?: CacheableTracesOptions
    logs?: CacheableSignalFilterOptions
    metrics?: CacheableSignalFilterOptions
    privacyMode?: boolean
    disabled?: boolean
    defaultOptIn?: boolean
    enableLocalEvaluation?: boolean
    fetch?: unknown
}

type PostHogConstructor<TClient, TOptions extends CacheablePostHogOptions> = new (
    projectToken: string,
    options?: Partial<TOptions>
) => TClient

type PrivacyProfile = {
    beforeSend: unknown[]
    beforeSpanSend: unknown[]
    logsBeforeSend: unknown[]
    metricsBeforeSend: unknown[]
    privacyMode: boolean
    disabled: boolean
    defaultOptOut: boolean
    disableLocalEvaluation: boolean
    fetch?: unknown
}

type CacheMeta = {
    initialOptions: Map<string, Record<string, unknown>>
    warnedSignatures: Map<string, Set<string>>
    privacyProfiles: Map<string, PrivacyProfile>
    baselineKeys: Map<string, string>
    retainedBaselines?: Map<string, PrivacyProfile>
    inFlightShutdowns?: Set<Promise<void>>
}

export type ClientCacheOptions = {
    initializerHint?: string
    ignoredMismatchKeys?: readonly string[]
}

// Share per-cache metadata through globalThis so separate Next.js webpack layers
// (e.g. instrumentation vs App Router) inspect the same initial options and
// deduplicate warnings while remaining isolated per cache Map instance.
const CACHE_META_KEY = Symbol.for('posthog-nextjs.client-cache-meta')
const metaHolder = globalThis as typeof globalThis & {
    [CACHE_META_KEY]?: WeakMap<object, CacheMeta>
}
const cacheMetaMap = (metaHolder[CACHE_META_KEY] ??= new WeakMap<object, CacheMeta>())

// `host` is part of the cache key.
const IGNORED_OPTION_MISMATCH_KEYS = new Set(['host'])

const DEFAULT_INITIALIZER_HINT = 'Pass matching posthog-node options to each initializer.'

function getCacheMeta(cache: object): CacheMeta {
    let meta = cacheMetaMap.get(cache)
    if (!meta) {
        meta = {
            initialOptions: new Map<string, Record<string, unknown>>(),
            warnedSignatures: new Map<string, Set<string>>(),
            privacyProfiles: new Map<string, PrivacyProfile>(),
            baselineKeys: new Map<string, string>(),
            retainedBaselines: new Map<string, PrivacyProfile>(),
            inFlightShutdowns: new Set<Promise<void>>(),
        }
        cacheMetaMap.set(cache, meta)
    }
    return meta
}

function hasBeforeSend(value: unknown): boolean {
    return isFunction(value) || (isArray(value) && value.length > 0)
}

function extractHookFunctions(value: unknown): unknown[] {
    if (isFunction(value)) {
        return [value]
    }
    if (isArray(value)) {
        return value.filter(isFunction)
    }
    return []
}

function extractBeforeSpanSendHooks(traces: unknown): unknown[] {
    if (!isObject(traces)) {
        return []
    }
    return extractHookFunctions((traces as CacheableTracesOptions).beforeSpanSend)
}

function extractSignalBeforeSendHooks(signal: unknown): unknown[] {
    if (!isObject(signal)) {
        return []
    }
    return extractHookFunctions((signal as CacheableSignalFilterOptions).beforeSend)
}

function computePrivacyFlags(options?: CacheablePostHogOptions): string {
    let flags = ''
    const beforeSend = options?.beforeSend ?? options?.before_send
    if (hasBeforeSend(beforeSend)) {
        flags += 'b'
    }
    if (extractBeforeSpanSendHooks(options?.traces).length > 0) {
        flags += 's'
    }
    if (extractSignalBeforeSendHooks(options?.logs).length > 0) {
        flags += 'l'
    }
    if (extractSignalBeforeSendHooks(options?.metrics).length > 0) {
        flags += 'm'
    }
    if (options?.privacyMode === true) {
        flags += 'p'
    }
    if (options?.disabled === true) {
        flags += 'd'
    }
    if (options?.defaultOptIn === false) {
        flags += 'o'
    }
    return flags
}

function stripTrailingSlashes(value: string): string {
    let end = value.length
    while (end > 0 && value.charCodeAt(end - 1) === 47) {
        end--
    }
    return end === value.length ? value : value.slice(0, end)
}

function normalizeCacheHost(host?: string): string {
    const trimmed = isString(host) ? host.trim() : ''
    if (!trimmed) {
        return ''
    }
    try {
        // oxlint-disable-next-line compat/compat
        const parsed = new URL(trimmed)
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            const normalizedPath = stripTrailingSlashes(parsed.pathname)
            return `${parsed.origin}${normalizedPath}${parsed.search}${parsed.hash}`
        }
    } catch {
        // Fall back to trimming trailing slashes for non-URL host strings.
    }
    return stripTrailingSlashes(trimmed)
}

function toPrivacyProfile(options?: CacheablePostHogOptions): PrivacyProfile {
    const beforeSend = options?.beforeSend ?? options?.before_send
    return {
        beforeSend: hasBeforeSend(beforeSend) ? (isArray(beforeSend) ? [...beforeSend] : [beforeSend]) : [],
        beforeSpanSend: extractBeforeSpanSendHooks(options?.traces),
        logsBeforeSend: extractSignalBeforeSendHooks(options?.logs),
        metricsBeforeSend: extractSignalBeforeSendHooks(options?.metrics),
        privacyMode: options?.privacyMode === true,
        disabled: options?.disabled === true,
        defaultOptOut: options?.defaultOptIn === false,
        disableLocalEvaluation: options?.enableLocalEvaluation === false,
        fetch: isFunction(options?.fetch) ? options.fetch : undefined,
    }
}

function mergeHookChains(base: unknown[], next: unknown[]): unknown[] {
    return [...base, ...next.filter((hook) => !base.includes(hook))]
}

function mergePrivacyProfiles(
    base: PrivacyProfile | undefined,
    next: PrivacyProfile | undefined
): PrivacyProfile | undefined {
    if (!base) {
        return next
    }
    if (!next) {
        return base
    }
    return {
        beforeSend: mergeHookChains(base.beforeSend, next.beforeSend),
        beforeSpanSend: mergeHookChains(base.beforeSpanSend, next.beforeSpanSend),
        logsBeforeSend: mergeHookChains(base.logsBeforeSend, next.logsBeforeSend),
        metricsBeforeSend: mergeHookChains(base.metricsBeforeSend, next.metricsBeforeSend),
        privacyMode: base.privacyMode || next.privacyMode,
        disabled: base.disabled || next.disabled,
        defaultOptOut: base.defaultOptOut || next.defaultOptOut,
        disableLocalEvaluation: base.disableLocalEvaluation || next.disableLocalEvaluation,
        fetch: base.fetch ?? next.fetch,
    }
}

/**
 * Builds options for a client created for a privacy profile that is not cached yet, carrying
 * over the protections of the first client created for the same project token and host
 * (normally the startup client from `register()`), so a new profile never drops them.
 */
function inheritBaselineProtections<TOptions extends CacheablePostHogOptions>(
    cache: Map<string, unknown>,
    meta: CacheMeta,
    baseKey: string,
    options?: Partial<TOptions>
): Partial<TOptions> | undefined {
    const baselineKey = meta.baselineKeys.get(baseKey)
    const activeBaseline = baselineKey && cache.has(baselineKey) ? meta.privacyProfiles.get(baselineKey) : undefined
    const baseline = mergePrivacyProfiles(meta.retainedBaselines?.get(baseKey), activeBaseline)
    if (!baseline) {
        return options
    }
    const requested = toPrivacyProfile(options)
    const hasRequestedTraces = Boolean(options?.traces)
    const inheritedBeforeSend = baseline.beforeSend.filter((hook) => !requested.beforeSend.includes(hook))
    const inheritedBeforeSpanSend = hasRequestedTraces
        ? baseline.beforeSpanSend.filter((hook) => !requested.beforeSpanSend.includes(hook))
        : []
    const inheritedLogsBeforeSend = baseline.logsBeforeSend.filter((hook) => !requested.logsBeforeSend.includes(hook))
    const inheritedMetricsBeforeSend = baseline.metricsBeforeSend.filter(
        (hook) => !requested.metricsBeforeSend.includes(hook)
    )
    const inheritPrivacyMode = baseline.privacyMode && !requested.privacyMode
    const inheritDisabled = baseline.disabled && !requested.disabled
    const inheritDefaultOptOut = baseline.defaultOptOut && !requested.defaultOptOut
    const inheritDisableLocalEval = baseline.disableLocalEvaluation && !requested.disableLocalEvaluation
    const inheritFetch = !isUndefined(baseline.fetch) && isUndefined(requested.fetch)
    if (
        inheritedBeforeSend.length === 0 &&
        inheritedBeforeSpanSend.length === 0 &&
        inheritedLogsBeforeSend.length === 0 &&
        inheritedMetricsBeforeSend.length === 0 &&
        !inheritPrivacyMode &&
        !inheritDisabled &&
        !inheritDefaultOptOut &&
        !inheritDisableLocalEval &&
        !inheritFetch
    ) {
        return options
    }
    const { before_send: _beforeSendAlias, ...rest } = options ?? {}
    const beforeSend = [...inheritedBeforeSend, ...requested.beforeSend]
    const beforeSpanSend = [...inheritedBeforeSpanSend, ...requested.beforeSpanSend]
    const logsBeforeSend = [...inheritedLogsBeforeSend, ...requested.logsBeforeSend]
    const metricsBeforeSend = [...inheritedMetricsBeforeSend, ...requested.metricsBeforeSend]
    // oxlint-disable-next-line typescript/consistent-type-assertions
    return {
        ...rest,
        ...(beforeSend.length > 0 ? { beforeSend } : {}),
        ...(inheritedBeforeSpanSend.length > 0
            ? {
                  traces: {
                      ...(isObject(options?.traces) ? (options.traces as CacheableTracesOptions) : {}),
                      beforeSpanSend,
                  },
              }
            : {}),
        ...(inheritedLogsBeforeSend.length > 0
            ? {
                  logs: {
                      ...(isObject(options?.logs) ? (options.logs as CacheableSignalFilterOptions) : {}),
                      beforeSend: logsBeforeSend,
                  },
              }
            : {}),
        ...(inheritedMetricsBeforeSend.length > 0
            ? {
                  metrics: {
                      ...(isObject(options?.metrics) ? (options.metrics as CacheableSignalFilterOptions) : {}),
                      beforeSend: metricsBeforeSend,
                  },
              }
            : {}),
        ...(inheritPrivacyMode || requested.privacyMode ? { privacyMode: true } : {}),
        ...(inheritDisabled || requested.disabled ? { disabled: true } : {}),
        ...(inheritDefaultOptOut || requested.defaultOptOut ? { defaultOptIn: false } : {}),
        ...(inheritDisableLocalEval ? { enableLocalEvaluation: false } : {}),
        ...(inheritFetch ? { fetch: baseline.fetch } : {}),
    } as Partial<TOptions>
}

function hasAllFlags(candidateFlags: string, requiredFlags: string): boolean {
    for (let i = 0; i < requiredFlags.length; i++) {
        if (!candidateFlags.includes(requiredFlags[i])) {
            return false
        }
    }
    return true
}

function buildCacheKey(baseKey: string, flags: string): string {
    return flags ? `${baseKey}\0${flags}` : baseKey
}

function parseCacheKey(cacheKey: string): { baseKey: string; flags: string } {
    const separatorIndex = cacheKey.indexOf('\0')
    if (separatorIndex === -1) {
        return { baseKey: cacheKey, flags: '' }
    }
    return {
        baseKey: cacheKey.slice(0, separatorIndex),
        flags: cacheKey.slice(separatorIndex + 1),
    }
}

function findCachedClient<TClient>(
    cache: Map<string, Promise<TClient> | TClient>,
    baseKey: string,
    requiredFlags: string
): { key: string; entry: Promise<TClient> | TClient } | undefined {
    const exactKey = buildCacheKey(baseKey, requiredFlags)
    const exactEntry = cache.get(exactKey)
    if (exactEntry) {
        return { key: exactKey, entry: exactEntry }
    }

    for (const [entryKey, entryValue] of cache.entries()) {
        const parsed = parseCacheKey(entryKey)
        if (parsed.baseKey === baseKey && hasAllFlags(parsed.flags, requiredFlags)) {
            return { key: entryKey, entry: entryValue }
        }
    }

    return undefined
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (!isObject(value)) {
        return false
    }
    const proto = Object.getPrototypeOf(value)
    return isNull(proto) || proto === Object.prototype
}

function areOptionValuesEqual(a: unknown, b: unknown, depth = 0): boolean {
    if (Object.is(a, b)) {
        return true
    }
    if (depth >= 8) {
        return false
    }
    if (isArray(a) && isArray(b)) {
        if (a.length !== b.length) {
            return false
        }
        return a.every((item, index) => areOptionValuesEqual(item, b[index], depth + 1))
    }
    if (isPlainObject(a) && isPlainObject(b)) {
        const aEntries = Object.entries(a).filter(([, value]) => !isUndefined(value))
        const bEntries = Object.entries(b).filter(([, value]) => !isUndefined(value))
        if (aEntries.length !== bEntries.length) {
            return false
        }
        return aEntries.every(
            ([key, value]) =>
                Object.prototype.hasOwnProperty.call(b, key) && areOptionValuesEqual(value, b[key], depth + 1)
        )
    }
    return false
}

function snapshotDefinedOptions(options?: object): Record<string, unknown> {
    const snapshot: Record<string, unknown> = {}
    if (!options) {
        return snapshot
    }
    for (const [key, value] of Object.entries(options)) {
        if (!isUndefined(value)) {
            snapshot[key] = value
        }
    }
    return snapshot
}

function warnOnIgnoredOptions(meta: CacheMeta, key: string, options?: object, cacheOptions?: ClientCacheOptions): void {
    if (!options) {
        return
    }
    const initial = meta.initialOptions.get(key)
    if (!initial) {
        return
    }
    const extraIgnoredKeys = cacheOptions?.ignoredMismatchKeys?.length
        ? new Set(cacheOptions.ignoredMismatchKeys)
        : undefined
    const ignoredKeys: string[] = []
    for (const [optionKey, optionValue] of Object.entries(options)) {
        if (
            isUndefined(optionValue) ||
            IGNORED_OPTION_MISMATCH_KEYS.has(optionKey) ||
            extraIgnoredKeys?.has(optionKey)
        ) {
            continue
        }
        if (!areOptionValuesEqual(optionValue, initial[optionKey])) {
            ignoredKeys.push(optionKey)
        }
    }
    if (ignoredKeys.length === 0) {
        return
    }
    ignoredKeys.sort()
    const signature = ignoredKeys.join(',')
    let warnedForKey = meta.warnedSignatures.get(key)
    if (warnedForKey?.has(signature)) {
        return
    }
    if (!warnedForKey) {
        warnedForKey = new Set<string>()
        meta.warnedSignatures.set(key, warnedForKey)
    }
    warnedForKey.add(signature)
    const hint = cacheOptions?.initializerHint ?? DEFAULT_INITIALIZER_HINT
    // oxlint-disable-next-line no-console
    console.warn(
        `[PostHog Next.js] PostHog client was already initialized for this project token and host; ignoring option(s): ${ignoredKeys.join(', ')}. ${hint}`
    )
}

// Auto-detect waitUntil from @vercel/functions at module load.
// Fails gracefully in environments where it's not available.
const autoDetectedWaitUntil: Promise<WaitUntil | undefined> = import(/* webpackIgnore: true */ '@vercel/functions')
    .then((mod) => mod.waitUntil)
    .catch(() => undefined)

/**
 * Returns a cached PostHog client, creating one if needed.
 *
 * Clients are cached by project key + host with one-way privacy-aware lookup over
 * `beforeSend`, `traces.beforeSpanSend`, `logs.beforeSend`, `metrics.beforeSend`,
 * `privacyMode`, `disabled`, and `defaultOptIn: false`:
 * - Exact privacy-profile hits reuse the cached client.
 * - Callers with a subset of privacy flags reuse an already-cached stricter client
 *   for the same project key + host so startup configuration (e.g. `createRegister`
 *   with `beforeSend`, `traces.beforeSpanSend`, `logs.beforeSend`, `metrics.beforeSend`,
 *   `privacyMode`, or `defaultOptIn: false`) is shared and inherited everywhere.
 * - Callers requiring privacy flags not present on any cached client fail closed
 *   and receive a new client with those protections enforced, plus the `beforeSend`,
 *   `traces.beforeSpanSend` (when `traces` is requested), `logs.beforeSend`,
 *   `metrics.beforeSend`, `privacyMode`, `disabled`, `defaultOptIn: false`,
 *   `enableLocalEvaluation: false`, and custom `fetch` protections of the first client
 *   for that key.
 *
 * When an existing client is reused, subsequent calls with different non-key options
 * (e.g. `flushAt`, `flushInterval`, `secretKey`, or a different `beforeSend` function)
 * warn once per ignored option set.
 *
 * On first call, awaits auto-detection of @vercel/functions waitUntil
 * and merges it into options. Explicit options.waitUntil takes priority.
 */
export async function getOrCreatePostHogClient<TClient, TOptions extends CacheablePostHogOptions>(
    cache: Map<string, Promise<TClient> | TClient>,
    PostHogClient: PostHogConstructor<TClient, TOptions>,
    projectToken: string,
    options?: Partial<TOptions>,
    cacheOptions?: ClientCacheOptions
): Promise<TClient> {
    const baseKey = `${projectToken}:${normalizeCacheHost(options?.host)}`
    const requiredFlags = computePrivacyFlags(options)
    const meta = getCacheMeta(cache)
    const matched = findCachedClient(cache, baseKey, requiredFlags)
    if (matched) {
        const client = await matched.entry
        if (cache.get(matched.key) === matched.entry) {
            warnOnIgnoredOptions(meta, matched.key, options, cacheOptions)
        }
        return client
    }

    const clientOptions = inheritBaselineProtections(cache, meta, baseKey, options)
    const clientKey = buildCacheKey(baseKey, computePrivacyFlags(clientOptions))
    let initialSnapshot: Record<string, unknown> | undefined
    const pending = (async () => {
        const waitUntil = options?.waitUntil ?? (await autoDetectedWaitUntil)
        const waitUntilOptions = waitUntil ? { waitUntil } : {}
        // TOptions may declare `waitUntil` narrower than the cacheable base type, so the
        // compiler cannot prove the injected base-typed waitUntil assignable to Partial<TOptions>
        // oxlint-disable-next-line typescript/consistent-type-assertions
        const mergedOptions = {
            ...waitUntilOptions,
            ...clientOptions,
        } as Partial<TOptions>
        const client = new PostHogClient(projectToken, mergedOptions)
        // Compare later callers against what this caller asked for, not the inherited protections.
        initialSnapshot = snapshotDefinedOptions({ ...waitUntilOptions, ...options })
        return client
    })()

    cache.set(clientKey, pending)
    meta.privacyProfiles.set(clientKey, toPrivacyProfile(clientOptions))
    const baselineKey = meta.baselineKeys.get(baseKey)
    if (!baselineKey || !cache.has(baselineKey)) {
        meta.baselineKeys.set(baseKey, clientKey)
    }

    try {
        const client = await pending
        if (cache.get(clientKey) === pending && initialSnapshot) {
            meta.initialOptions.set(clientKey, initialSnapshot)
            meta.warnedSignatures.delete(clientKey)
        }
        return client
    } catch (error) {
        if (cache.get(clientKey) === pending) {
            cache.delete(clientKey)
            meta.initialOptions.delete(clientKey)
            meta.privacyProfiles.delete(clientKey)
            if (meta.baselineKeys.get(baseKey) === clientKey) {
                meta.baselineKeys.delete(baseKey)
            }
        }
        throw error
    }
}

type ShutdownablePostHogClient = {
    shutdown?: (shutdownTimeoutMs?: number) => Promise<void>
}

/**
 * Shuts down and evicts all cached PostHog clients (including any in-flight
 * cold-start initializations). Startup privacy baselines are retained so any
 * caller running during or after shutdown still inherits them rather than
 * creating an unprotected client. Safe to call repeatedly or concurrently;
 * teardown errors are logged rather than thrown.
 */
export async function shutdownCachedPostHogClients<TClient extends ShutdownablePostHogClient>(
    cache: Map<string, Promise<TClient> | TClient>,
    shutdownTimeoutMs?: number
): Promise<void> {
    const meta = getCacheMeta(cache)
    const inFlightShutdowns = (meta.inFlightShutdowns ??= new Set<Promise<void>>())
    const retainedBaselines = (meta.retainedBaselines ??= new Map<string, PrivacyProfile>())
    const priorShutdowns = Array.from(inFlightShutdowns)
    const entries = Array.from(cache.entries())
    const retainedSnapshots = new Map<
        Promise<TClient> | TClient,
        { baseKey: string; profile: PrivacyProfile; previous: PrivacyProfile | undefined }
    >()

    for (const [key, entry] of entries) {
        if (cache.get(key) === entry) {
            const { baseKey } = parseCacheKey(key)
            if (meta.baselineKeys.get(baseKey) === key) {
                const profile = meta.privacyProfiles.get(key)
                if (profile) {
                    const previous = retainedBaselines.get(baseKey)
                    const merged = mergePrivacyProfiles(previous, profile)!
                    retainedBaselines.set(baseKey, merged)
                    retainedSnapshots.set(entry, { baseKey, profile: merged, previous })
                }
                meta.baselineKeys.delete(baseKey)
            }
            cache.delete(key)
            meta.initialOptions.delete(key)
            meta.privacyProfiles.delete(key)
            meta.warnedSignatures.delete(key)
        }
    }

    if (entries.length > 0) {
        const currentShutdown = Promise.allSettled(
            entries.map(async ([, entry]) => {
                let client: TClient
                try {
                    client = await entry
                } catch {
                    // Initialization failed and was already surfaced to the caller that started it;
                    // roll back any retained baseline captured from this rejected entry.
                    const snapshot = retainedSnapshots.get(entry)
                    if (snapshot && retainedBaselines.get(snapshot.baseKey) === snapshot.profile) {
                        if (snapshot.previous) {
                            retainedBaselines.set(snapshot.baseKey, snapshot.previous)
                        } else {
                            retainedBaselines.delete(snapshot.baseKey)
                        }
                    }
                    return
                }

                if (isFunction(client?.shutdown)) {
                    try {
                        await client.shutdown(shutdownTimeoutMs)
                    } catch (error) {
                        // oxlint-disable-next-line no-console
                        console.warn('[PostHog Next.js] Failed to shut down PostHog client:', error)
                    }
                }
            })
        ).then(() => undefined)

        inFlightShutdowns.add(currentShutdown)
        const trackedShutdown = currentShutdown.finally(() => {
            inFlightShutdowns.delete(currentShutdown)
        })
        await Promise.all([...priorShutdowns, trackedShutdown])
        return
    }

    if (priorShutdowns.length > 0) {
        await Promise.all(priorShutdowns)
    }
}

/**
 * Internal test helper: shuts down cached clients and clears retained privacy
 * baselines so subsequent tests start from a blank slate.
 */
export async function resetCachedPostHogClients<TClient extends ShutdownablePostHogClient>(
    cache: Map<string, Promise<TClient> | TClient>,
    shutdownTimeoutMs?: number
): Promise<void> {
    await shutdownCachedPostHogClients(cache, shutdownTimeoutMs)
    getCacheMeta(cache).retainedBaselines?.clear()
}
