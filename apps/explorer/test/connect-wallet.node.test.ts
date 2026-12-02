import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ConnectWallet, servesFaucet } from '#comps/ConnectWallet'

vi.mock('@tanstack/react-router', () => ({
	ClientOnly: ({ children }: { children: ReactNode }) => children,
	Link: ({ children }: { children: ReactNode }) => children,
}))

vi.mock('wagmi', () => ({
	useChains: () => [{ id: 787223, name: 'NVNM Testnet' }],
	useClient: () => ({}),
	useConnect: () => ({ isPending: false }),
	useConnection: () => ({
		address: '0x0000000000000000000000000000000000000001',
		chain: { id: 1 },
		connector: { id: 'injected', name: 'Browser' },
	}),
	useConnectors: () => [{ id: 'injected', name: 'Browser' }],
	useDisconnect: () => ({ mutate: vi.fn() }),
	useSwitchChain: () => ({ isSuccess: false, mutate: vi.fn() }),
}))

vi.mock('wagmi/tempo', () => ({
	Hooks: {
		fee: {
			useSetUserTokenSync: () => ({ mutate: vi.fn() }),
			useUserToken: () => ({ data: undefined }),
		},
	},
}))

vi.mock('#wagmi.config.ts', () => ({
	getTempoChain: () => ({ id: 787223 }),
}))

vi.mock('#lib/env.ts', () => ({
	getApiUrl: () => new URL('http://localhost'),
	getTempoEnv: () => 'nvnm-testnet',
	isTestnet: () => true,
}))

/** The wallet, connected, with what the node said of its faucet if it was asked. */
function renderConnectedWallet(faucet?: boolean) {
	const client = new QueryClient()
	if (faucet !== undefined) client.setQueryData(['faucet', 787223], faucet)
	return renderToStaticMarkup(
		createElement(
			QueryClientProvider,
			{ client },
			createElement(ConnectWallet),
		),
	)
}

describe('NVNM testnet wallet actions', () => {
	it('offers the faucet only where the node serves it', () => {
		expect(renderConnectedWallet()).toContain('Connected as')
		expect(renderConnectedWallet()).not.toContain('Fund from faucet')
		expect(renderConnectedWallet(false)).not.toContain('Fund from faucet')
		expect(renderConnectedWallet(true)).toContain('Fund from faucet')
	})

	it('asks the node for its faucet without funding anyone', async () => {
		const node = (code?: number) => ({
			request: vi.fn(() =>
				Promise.reject(Object.assign(new Error(), { code })),
			),
		})
		const faucet = node(-32602) // invalid params: no address to fund
		expect(await servesFaucet(faucet)).toBe(true)
		expect(faucet.request).toHaveBeenCalledWith({
			method: 'tempo_fundAddress',
			params: [],
		})
		expect(await servesFaucet(node(-32601))).toBe(false) // method not found
		await expect(servesFaucet(node())).rejects.toThrow() // a timeout: not cached
	})

	it('names the selected network when adding it to a wallet', () => {
		const html = renderConnectedWallet()
		expect(html).toContain('NVNM Testnet')
		expect(html).not.toContain('Add Tempo')
	})
})
