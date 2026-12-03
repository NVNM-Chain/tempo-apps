import { describe, expect, it } from 'vitest'
import {
	getCanonicalExplorerUrl,
	getExplorerHostPolicy,
	getExplorerWebApplication,
	withExplorerIndexingHeaders,
} from '#lib/explorer-indexing.ts'

const NVNM_HOST = 'scan.nvnm.canary.mantrachain.dev'

describe('explorer host policy', () => {
	it('redirects the chain-id alias to the canonical host', () => {
		expect(
			getExplorerHostPolicy(
				`https://scan.787222.nvnm.canary.mantrachain.dev/blocks`,
			),
		).toEqual({
			type: 'redirect',
			location: `https://${NVNM_HOST}/blocks`,
		})
	})

	it("redirects mainnet's first host to its own domain, path and query kept", () => {
		expect(
			getExplorerHostPolicy(
				'https://scan.nvnm.mainnet.nvnmchain.io/tx/0xabc?x=1',
			),
		).toEqual({
			type: 'redirect',
			location: 'https://nvnmscan.io/tx/0xabc?x=1',
		})
		expect(
			getExplorerHostPolicy('https://scan.nvnm.mainnet.nvnmchain.io/'),
		).toEqual({ type: 'redirect', location: 'https://nvnmscan.io/' })
	})

	it('leaves the canonical hosts alone', () => {
		expect(getExplorerHostPolicy(`https://${NVNM_HOST}/`)).toBeUndefined()
		expect(getExplorerHostPolicy('https://nvnmscan.io/blocks')).toBeUndefined()
	})

	it('no longer recognises Tempo public hosts', () => {
		expect(getExplorerHostPolicy('https://explore.tempo.xyz/')).toBeUndefined()
		expect(
			getExplorerHostPolicy('https://explore.testnet.tempo.xyz/'),
		).toBeUndefined()
	})
})

describe('indexing headers', () => {
	it('marks the internal devnet noindex', () => {
		const response = withExplorerIndexingHeaders(
			`https://${NVNM_HOST}/blocks`,
			new Response('ok'),
		)
		expect(response.headers.get('x-robots-tag')).toContain('noindex')
	})
})

describe('canonical urls and schema.org payload', () => {
	it('builds canonical urls for the nvnm-canary env', () => {
		expect(getCanonicalExplorerUrl('nvnm-canary', '/tokens')).toBe(
			`https://${NVNM_HOST}/tokens`,
		)
	})

	it('builds canonical urls for the testnet deployment', () => {
		expect(getCanonicalExplorerUrl('nvnm-testnet', '/tokens')).toBe(
			'https://scan.nvnm.testnet.nvnmchain.io/tokens',
		)
	})

	it("builds mainnet's canonical urls on its own domain", () => {
		expect(getCanonicalExplorerUrl('nvnm-mainnet', '/tokens')).toBe(
			'https://nvnmscan.io/tokens',
		)
	})

	it('describes the application as the NVNMChain explorer', () => {
		expect(getExplorerWebApplication('nvnm-canary')).toMatchObject({
			'@id': `https://${NVNM_HOST}/#application`,
			name: 'NVNMChain Explorer',
			url: `https://${NVNM_HOST}/`,
		})
	})
})
