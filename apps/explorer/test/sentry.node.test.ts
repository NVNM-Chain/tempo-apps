import { afterEach, expect, it, vi } from 'vitest'
import { initSentry } from '#lib/sentry'

const { init } = vi.hoisted(() => ({ init: vi.fn() }))

vi.mock('@sentry/react', () => ({
	init,
	tanstackRouterBrowserTracingIntegration: () => ({}),
}))

afterEach(() => {
	vi.unstubAllEnvs()
	vi.unstubAllGlobals()
	init.mockReset()
})

it('reports nowhere when the build names no DSN', () => {
	vi.stubEnv('VITE_SENTRY_DSN', '')
	initSentry({} as never)
	expect(init).not.toHaveBeenCalled()
})

it('reports to the DSN the build names', () => {
	const dsn = 'https://key@o1.ingest.sentry.io/1'
	vi.stubEnv('VITE_SENTRY_DSN', dsn)
	vi.stubGlobal('__BUILD_VERSION__', 'test')
	initSentry({} as never)
	expect(init).toHaveBeenCalledWith(expect.objectContaining({ dsn }))
})
