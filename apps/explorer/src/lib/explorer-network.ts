import type { TempoEnv } from './env'

/** NVNM chains only — Tempo's public networks are not served by this build. */
const EXPLORER_NETWORKS = [
	{
		env: 'nvnm-mainnet',
		label: 'NVNM Mainnet',
		host: 'https://scan.nvnm.mainnet.nvnmchain.io',
		dotClassName: 'bg-positive',
	},
	{
		env: 'nvnm-testnet',
		label: 'NVNM Testnet',
		host: 'https://scan.nvnm.testnet.nvnmchain.io',
		dotClassName: 'bg-amber-400',
	},
	{
		env: 'nvnm-canary',
		label: 'NVNM Canary',
		host: 'https://scan.nvnm.canary.mantrachain.dev',
		dotClassName: 'bg-amber-400',
	},
] as const

/** Networks offered in the header switcher: Canary on its own build, and elsewhere only by `VITE_SHOW_CANARY`. */
export const EXPLORER_NETWORK_OPTIONS = EXPLORER_NETWORKS.filter(
	(option) =>
		option.env !== 'nvnm-canary' ||
		import.meta.env.VITE_TEMPO_ENV === 'nvnm-canary' ||
		import.meta.env.VITE_SHOW_CANARY === 'true',
)

export function getActiveExplorerNetworkOption(tempoEnv: TempoEnv) {
	const option = EXPLORER_NETWORKS.find(
		(candidate) => candidate.env === tempoEnv,
	)
	if (!option) throw new Error(`Unknown explorer network: ${tempoEnv}`)
	return option
}

export function buildExplorerNetworkHref(
	host: string,
	path: string,
	options?: buildExplorerNetworkHref.Options,
): string {
	const targetPath = options?.fallbackToHome ? '/' : path
	return `${host}${targetPath.startsWith('/') ? targetPath : `/${targetPath}`}`
}

export namespace buildExplorerNetworkHref {
	export interface Options {
		fallbackToHome?: boolean
	}
}

export function isExplorerNetworkPathPreservable(path: string): boolean {
	const pathname = path.split(/[?#]/, 1)[0]

	return [
		/^\/$/,
		/^\/blocks\/?$/,
		/^\/tokens\/?$/,
		/^\/fee-amm\/?$/,
		/^\/tx\/[^/]+\/?$/,
		/^\/receipt\/[^/]+\/?$/,
		/^\/block\/[^/]+\/?$/,
		/^\/block\/countdown\/[^/]+\/?$/,
		/^\/address\/[^/]+\/?$/,
		/^\/token\/[^/]+\/?$/,
	].some((pattern) => pattern.test(pathname))
}
