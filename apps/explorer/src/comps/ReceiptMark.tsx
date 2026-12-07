/** The brand atop a receipt, as the header draws it; the PDF export waits for the logo to load. */
export function ReceiptMark() {
	return (
		<span className="flex items-center gap-[6px]">
			<img src="/logo.svg" alt="" className="size-[16px]" />
			<span className="text-[14px] leading-[16px] font-semibold text-primary">
				nvnmchain
			</span>
		</span>
	)
}
