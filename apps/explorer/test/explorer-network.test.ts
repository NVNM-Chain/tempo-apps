import { afterEach, describe, expect, it, vi } from 'vitest'
import {
	buildExplorerNetworkHref,
	getActiveExplorerNetworkOption,
	isExplorerNetworkPathPreservable,
} from '#lib/explorer-network.ts'
import { nvnmChainByEnv } from '#lib/chains'
import { getFeeTokenForChain } from '#lib/fee-token'

const NVNM_HOST = 'https://scan.nvnm.canary.mantrachain.dev'
const MAINNET_HOST = 'https://scan.nvnm.mainnet.nvnmchain.io'
const TESTNET_HOST = 'https://scan.nvnm.testnet.nvnmchain.io'

const SAMPLE_HASH =
	'0x0000000000000000000000000000000000000000000000000000000000000000'
const SAMPLE_ADDRESS = '0x20c0000000000000000000000000000000000000'

describe('explorer network switcher hrefs', () => {
	afterEach(() => {
		vi.unstubAllEnvs()
	})

	it.each([
		['nvnm-testnet', '', ['nvnm-mainnet', 'nvnm-testnet']],
		['nvnm-testnet', 'true', ['nvnm-mainnet', 'nvnm-testnet', 'nvnm-canary']],
		['nvnm-canary', '', ['nvnm-mainnet', 'nvnm-testnet', 'nvnm-canary']],
	])('a %s build with VITE_SHOW_CANARY=%j offers %j', async (build, flag, envs) => {
		vi.stubEnv('VITE_TEMPO_ENV', build)
		vi.stubEnv('VITE_SHOW_CANARY', flag)
		vi.resetModules()
		const { EXPLORER_NETWORK_OPTIONS } = await import(
			'#lib/explorer-network.ts'
		)
		expect(EXPLORER_NETWORK_OPTIONS.map((option) => option.env)).toEqual(envs)
	})

	it.each([
		['nvnm-mainnet', MAINNET_HOST],
		['nvnm-testnet', TESTNET_HOST],
		['nvnm-canary', NVNM_HOST],
	] as const)('resolves %s to %s', (env, host) => {
		expect(getActiveExplorerNetworkOption(env)).toMatchObject({ env, host })
	})

	it('connects testnet to its RPC, websocket and explorer with Tempo formatting', () => {
		const chain = nvnmChainByEnv['nvnm-testnet']
		expect(chain).toMatchObject({
			id: 787223,
			name: 'NVNM Testnet',
			testnet: true,
			feeToken: '0x20c0000000000000000000000000000000000000',
			rpcUrls: {
				default: {
					http: ['https://rpc.nvnm.testnet.nvnmchain.io'],
					webSocket: ['wss://rpc.nvnm.testnet.nvnmchain.io'],
				},
			},
			blockExplorers: {
				default: { url: TESTNET_HOST },
			},
		})
		expect(chain.formatters).toBe(nvnmChainByEnv['nvnm-canary'].formatters)
		expect(chain.serializers).toBe(nvnmChainByEnv['nvnm-canary'].serializers)
	})

	it.each([787222, 787223, 7872])("knows chain %i's fee token", (id) => {
		expect(getFeeTokenForChain(id)).toBe(
			'0x20c0000000000000000000000000000000000000',
		)
	})

	it.each([
		['transaction', `/tx/${SAMPLE_HASH}`],
		['receipt', `/receipt/${SAMPLE_HASH}`],
		['block', '/block/123456?page=2'],
		['address', `/address/${SAMPLE_ADDRESS}?tab=tokens&page=3`],
		['token compatibility route', `/token/${SAMPLE_ADDRESS}?tab=holders`],
		['fee amm route with hash', '/fee-amm#pools'],
	])('preserves the %s resource path when switching networks', (_, path) => {
		expect(buildExplorerNetworkHref(NVNM_HOST, path)).toBe(
			`${NVNM_HOST}${path}`,
		)
	})

	it('normalizes a path without a leading slash', () => {
		expect(buildExplorerNetworkHref(NVNM_HOST, 'blocks')).toBe(
			`${NVNM_HOST}/blocks`,
		)
	})

	it('falls back to home when asked', () => {
		expect(
			buildExplorerNetworkHref(NVNM_HOST, '/simulate', {
				fallbackToHome: true,
			}),
		).toBe(`${NVNM_HOST}/`)
	})

	it('classifies preservable paths', () => {
		expect(isExplorerNetworkPathPreservable('/blocks')).toBe(true)
		expect(isExplorerNetworkPathPreservable('/simulate')).toBe(false)
	})
})
