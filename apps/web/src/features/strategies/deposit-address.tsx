import { useId, useRef, useState } from "react";
import { DownloadIcon, ExternalLinkIcon, InfoIcon, Maximize2Icon, TriangleAlertIcon } from "lucide-react";
import { CHAIN_STABLES, CHAINS, explorerUrl, NATIVE, normalizeAsset, type ChainKey, type Wallet } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ChainIcon } from "@/components/common/chain-icon";
import { CopyTextButton } from "@/components/common/copy-button";
import { Modal } from "@/components/common/modal";
import { SourcesGear } from "@/components/common/sources-gear";
import { AssetSymbol } from "@/components/common/token-amount";
import { chainShortName } from "@/features/wallets/chain-names";
import { QrCode } from "@/features/wallets/qr-code";
import { UsedBefore } from "@/features/wallets/wallet-card";
import { useT } from "@/lib/i18n";
import { NetworkFees } from "./network-fees";

interface Props {
  wallet: Wallet;
  /** What the strategy pays with: decides what the address asks to be sent. */
  triggerAssets: readonly string[];
  gasTopUp: boolean;
  /** How many tokens the strategy buys: on Solana each one needs a token account. */
  tokens?: number;
  forwarding?: boolean;
  /** Other strategies that deposit into the same address. */
  sharedWith?: number;
}

/** The QR code as an SVG file: dark modules on white with the quiet zone, the way it is drawn on screen. */
function downloadQr(holder: HTMLElement | null, name: string) {
  const svg = holder?.querySelector("svg");
  if (!svg) return;
  const copy = svg.cloneNode(true) as SVGSVGElement;
  copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  const [, , w = "0", h = "0"] = (copy.getAttribute("viewBox") ?? "").split(" ");
  const background = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  background.setAttribute("width", w);
  background.setAttribute("height", h);
  background.setAttribute("fill", "#fff");
  copy.prepend(background);
  for (const path of copy.querySelectorAll("path")) path.setAttribute("fill", "#1b2236");
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(copy)], { type: "image/svg+xml" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name}.svg`;
  a.click();
  // Some browsers start the download after click() returns.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * The tokens to send here for buys and the coin that pays the fees, as icons with their symbols, from the strategy's own payment
 * assets: a strategy that pays with USDC never shows USDT.
 */
function SupportedAssets({ chain, assets }: { chain: ChainKey; assets: readonly string[] }) {
  const t = useT();
  const symbol = CHAINS[chain].nativeSymbol;
  const any = assets.includes("*");
  const nativeBuys = assets.includes(NATIVE);
  const stables = new Set(CHAIN_STABLES[chain].map((s) => s.address));
  // Stablecoins first, then the other tokens the strategy takes, as listed.
  const tokens = [...new Set(assets.filter((a) => a !== "*" && a !== NATIVE).map((a) => normalizeAsset(chain, a)))].sort(
    (a, b) => Number(stables.has(b)) - Number(stables.has(a)),
  );
  const shown = tokens.slice(0, 4);
  const chip = "inline-flex items-center rounded-full border bg-background py-0.5 pr-2.5 pl-1 text-sm font-medium";
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2 text-sm">
      <dt className="text-muted-foreground">{t("strategies.deposit.forBuys")}</dt>
      <dd className="flex flex-wrap items-center gap-1.5">
        {any ? (
          <span className="font-medium">{t("strategies.deposit.anyToken")}</span>
        ) : (
          <>
            {shown.map((a) => (
              <span key={a} className={chip}>
                <AssetSymbol chain={chain} asset={a} iconSize="sm" className="gap-1.5" />
              </span>
            ))}
            {tokens.length > shown.length && (
              <span className="text-xs text-muted-foreground">{t.plural("strategies.words.otherTokens", tokens.length - shown.length)}</span>
            )}
          </>
        )}
        {nativeBuys && (
          <span className={chip}>
            <AssetSymbol chain={chain} asset={NATIVE} iconSize="sm" className="gap-1.5" />
          </span>
        )}
      </dd>
      {!nativeBuys && (
        <>
          <dt className="text-muted-foreground">{t("strategies.deposit.forFees")}</dt>
          <dd className="flex items-center gap-1.5">
            <span className={chip}>
              <AssetSymbol chain={chain} asset={NATIVE} iconSize="sm" className="gap-1.5" />
            </span>
            <span className="sr-only">{symbol}</span>
          </dd>
        </>
      )}
    </dl>
  );
}

/**
 * Where to send money, in three parts: where (the network, said once, with the risk of another network in a short visible line),
 * what (the payment tokens and the fee coin as icons) and whether the fees are covered (a compact status under the address).
 * The address is the main element: a QR code beside it (enlarge, download), the whole address, and one main action, Copy.
 */
export function DepositAddress({ wallet, triggerAssets, gasTopUp, tokens = 0, forwarding = false, sharedWith = 0 }: Props) {
  const t = useT();
  const chain = CHAINS[wallet.chain];
  const network = chainShortName(wallet.chain);
  const networkId = useId();
  const riskId = useId();
  const addressBreak = Math.ceil(wallet.address.length / 2);
  const [enlarged, setEnlarged] = useState(false);
  const qr = useRef<HTMLDivElement>(null);
  const copyArea = useRef<HTMLDivElement>(null);

  function goToAddress() {
    copyArea.current?.scrollIntoView({ block: "center", behavior: "smooth" });
    copyArea.current?.querySelector("button")?.focus({ preventScroll: true });
  }

  return (
    <div className="@container/deposit">
      <div className="grid min-w-0 items-start gap-y-5 @min-[46rem]/deposit:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] @min-[46rem]/deposit:gap-x-7 @min-[46rem]/deposit:gap-y-0">
        <div className="flex min-w-0 flex-col gap-3 @min-[46rem]/deposit:col-start-2 @min-[46rem]/deposit:row-start-1 @min-[46rem]/deposit:self-stretch @min-[46rem]/deposit:border-s @min-[46rem]/deposit:ps-6">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <h3 id={networkId} className="flex items-center gap-2 text-base font-semibold">
                <ChainIcon chain={wallet.chain} size={22} />
                {t("strategies.deposit.onlyNetwork", { chain: network })}
              </h3>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={t("strategies.deposit.networkWhy", { chain: network })}
                    className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
                  >
                    <InfoIcon className="size-4" aria-hidden="true" />
                  </button>
                </TooltipTrigger>
                <TooltipContent className="max-w-64 text-left leading-snug">{t("strategies.deposit.networkWhy", { chain: network })}</TooltipContent>
              </Tooltip>
            </div>
            {/* The risk of using the wrong network stays visible before the address. */}
            <p id={riskId} className="flex items-start gap-1.5 text-xs text-muted-foreground">
              <TriangleAlertIcon className="mt-px size-3.5 shrink-0 text-warning" aria-hidden="true" />
              {t("strategies.deposit.lostWarning")}
            </p>
          </div>

          <SupportedAssets chain={wallet.chain} assets={triggerAssets} />
        </div>

        <section
          aria-label={t("strategies.deposit.title")}
          aria-describedby={`${networkId} ${riskId}`}
          className="grid min-w-0 items-start gap-4 sm:grid-cols-[10rem_minmax(0,1fr)] sm:items-center sm:gap-5 @min-[46rem]/deposit:col-start-1 @min-[46rem]/deposit:row-span-2 @min-[46rem]/deposit:row-start-1 @min-[46rem]/deposit:grid-cols-[12rem_minmax(0,1fr)]"
        >
          <div className="mx-auto flex w-40 max-w-full flex-col items-center gap-1 sm:w-full">
            <div ref={qr} className="w-full">
              <QrCode value={wallet.address} label={t("strategies.deposit.qr", { chain: chain.name })} className="ring-1 ring-foreground/10" />
            </div>
            <div className="flex gap-1">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={t("strategies.deposit.enlargeQr")} onClick={() => setEnlarged(true)}>
                    <Maximize2Icon />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t("strategies.deposit.enlargeQr")}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("strategies.deposit.downloadQr")}
                    onClick={() => downloadQr(qr.current, `${network}-${wallet.address.slice(0, 8)}`)}
                  >
                    <DownloadIcon />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t("strategies.deposit.downloadQr")}</TooltipContent>
              </Tooltip>
            </div>
          </div>

          <div className="flex min-w-0 flex-col gap-2">
            <h3 className="text-base font-semibold">{t("strategies.deposit.title")}</h3>
            <p data-private className="font-mono text-[13px] leading-relaxed wrap-anywhere select-all">
              {wallet.address.slice(0, addressBreak)}
              <wbr />
              {wallet.address.slice(addressBreak)}
            </p>
            <div ref={copyArea} className="flex flex-wrap items-center gap-2">
              <CopyTextButton value={wallet.address} size="lg" variant="default" className="flex-1 sm:flex-none">
                {t("explorer.copyAddress")}
              </CopyTextButton>
              {wallet.chain !== "mock" && (
                <>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button asChild variant="outline" size="icon-lg">
                        <a
                          href={explorerUrl(wallet.chain, "address", wallet.address)}
                          target="_blank"
                          rel="noreferrer noopener"
                          aria-label={t("explorer.openAddress")}
                        >
                          <ExternalLinkIcon />
                        </a>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>{t("explorer.openAddress")}</TooltipContent>
                  </Tooltip>
                  <SourcesGear section="explorers" />
                </>
              )}
            </div>
          </div>
        </section>

        <div className="flex min-w-0 flex-col gap-3 @min-[46rem]/deposit:col-start-2 @min-[46rem]/deposit:row-start-2 @min-[46rem]/deposit:self-stretch @min-[46rem]/deposit:border-s @min-[46rem]/deposit:ps-6 @min-[46rem]/deposit:pt-4">
          <NetworkFees wallet={wallet} tokens={tokens} forwarding={forwarding} topUp={gasTopUp} onTopUp={goToAddress} />
          {wallet.use && wallet.use.before.length > 0 && <UsedBefore before={wallet.use.before} />}
          {sharedWith > 0 && <p className="text-xs text-muted-foreground">{t.plural("strategies.cards.sharedWith", sharedWith)}</p>}
        </div>
      </div>

      <Modal
        open={enlarged}
        onOpenChange={setEnlarged}
        title={t("strategies.deposit.title")}
        description={t("strategies.deposit.onlyChain", { chain: network })}
        size="sm"
        bodyClassName="p-6"
      >
        <div className="flex flex-col items-center gap-5">
          <div className="w-72 max-w-full">
            <QrCode value={wallet.address} label={t("strategies.deposit.qr", { chain: chain.name })} className="ring-1 ring-foreground/10" />
          </div>
          <p data-private className="w-full text-center font-mono text-sm leading-relaxed [overflow-wrap:anywhere] select-all">
            {wallet.address}
          </p>
          <CopyTextButton value={wallet.address} variant="outline" className="h-11 w-full rounded-xl text-base">
            {t("explorer.copyAddress")}
          </CopyTextButton>
        </div>
      </Modal>
    </div>
  );
}
