import { type ComponentProps, type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeftIcon, ArrowRightIcon, CheckIcon, CircleAlertIcon, InfoIcon, LightbulbIcon } from "lucide-react";
import { formatUsd } from "@/lib/format";
import { toast } from "sonner";
import {
  addressFamily,
  CASH,
  CHAINS,
  DEFAULT_PRICING_POLICY,
  destinationOn,
  itemChain,
  type Basket,
  type ChainKey,
  type Strategy,
  type StrategyInput,
  type Wallet,
  laneShares,
} from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { TabsContent } from "@/components/ui/tabs";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { DraftNotice, DraftStatusLine } from "@/components/common/draft-notice";
import { classMix } from "@/features/baskets/class-mix";
import { says } from "@/features/live/toast-mood";
import { UnsavedChangesProvider, useUnsavedChanges } from "@/features/settings/leave-guard";
import { useAddressBook } from "@/hooks/use-address-book";
import { useOverview } from "@/hooks/use-overview";
import { useSettings } from "@/hooks/use-settings";
import { useSaveStrategy } from "@/hooks/use-strategies";
import { useTokensOnChains } from "@/hooks/use-tokens";
import { useVault } from "@/hooks/use-vault";
import { loadDraft, useDraftAutosave, useDraftScope } from "@/hooks/use-form-draft";
import { draftNoticeState, NEW_BASE } from "@/lib/drafts";
import { MAINNET_KEYS, ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { useLocale, useT } from "@/lib/i18n";
import { localValue } from "@/features/help/error-code-text";
import { DepositAddress } from "./deposit-address";
import { forwardAllowed, forwardOnChain, type SavedForward } from "./forward-guard";
import { LaneDeposits } from "./lane-deposits";
import { deliveryFamilies, gainsChain, tokensPerChain } from "./lane-model";
import { buildInput, defaultTriggers, draftFromStrategy, familyField, newStrategyDraft, type DraftErrors, type StrategyDraft } from "./strategy-draft";
import { changedFields, changesRouting, sanitizeStrategyDraft, strategyBase } from "./strategy-draft-store";
import { StrategyOverview } from "./strategy-overview";
import { StrategyPerformance } from "./strategy-performance";
import { firstInvalidSettingsSection, sectionLabel, type StrategySettingsSection } from "./strategy-sections";
import { StrategySettingsPanels } from "./strategy-settings-panels";
import { NewStrategyHeader, SettingsFooter, StrategyHeader, StrategyShell, type HeaderTab } from "./strategy-shell";
import type { SuggestedSetting } from "./suggested-setting";
import { activeBasketOf } from "./basket-mix";
import { type AfterSave, useSecondChain } from "./second-chain";
import { spansChains } from "./send-amounts";
import { autoStrategyName } from "./strategy-summary";
import { wizardNav } from "./wizard-model";

/** "preview" opens the overview with the dry run already showing. */
export type SheetTab = HeaderTab | "preview";

export interface SheetTarget {
  strategy?: Strategy;
  tab?: SheetTab;
  seed?: Partial<StrategyDraft>;
  /** Duplicate: a new strategy with `of`'s settings (`draft`), opened at Review. */
  copy?: { of: Strategy; draft: StrategyDraft };
  /** A setting to open on, with a suggested value filled in and not saved. */
  suggested?: SuggestedSetting;
}

interface Props {
  target: SheetTarget | null;
  wallets: Wallet[];
  baskets: Basket[];
  strategies: Strategy[];
  onClose: () => void;
  onRunNow: (s: Strategy) => void;
  onFund?: (s: Strategy) => void;
  onToggle: (s: Strategy, enabled: boolean) => void;
}

export function StrategyDialog({ target, ...rest }: Props) {
  // The leave guard asks before an in-app link or a reload drops unsaved edits (the same one the Settings pages use).
  return target ? (
    <UnsavedChangesProvider>
      <Editor key={target.strategy?.id ?? (target.copy ? `copy-${target.copy.of.id}` : "new")} target={target} {...rest} />
    </UnsavedChangesProvider>
  ) : null;
}

const TRIGGER_KEYS = ["triggerMode", "triggerNative", "triggerTokens"] as const;

/** Tokens of every basket a draft may buy (cash excluded). */
function basketTokensOf(d: StrategyDraft, baskets: Basket[]): string[] {
  const ids = d.allocMode === "basket" ? [d.basketId] : d.rotationBasketIds;
  return [...new Set(baskets.filter((b) => ids.includes(b.id)).flatMap((b) => b.items.map((i) => i.token)))].filter((t) => t !== CASH);
}

/** The same tokens with their chains (a token is a chain and an address), for looking them up. */
function basketTokenRefs(d: StrategyDraft, baskets: Basket[]): { chain: ChainKey; address: string }[] {
  const ids = d.allocMode === "basket" ? [d.basketId] : d.rotationBasketIds;
  const refs = baskets
    .filter((b) => ids.includes(b.id))
    .flatMap((b) => b.items.filter((i) => i.token !== CASH).map((i) => ({ chain: itemChain(i, b), address: i.token })));
  return [...new Map(refs.map((r) => [`${r.chain}:${r.address}`, r])).values()];
}

/** The free wallets a draft names for its deposit chains, by chain; those it has a wallet on already keep it. */
function namedWallets(d: StrategyDraft, wallets: Wallet[], lanes: Strategy["lanes"]): Partial<Record<ChainKey, string>> | null {
  const named = wallets.filter((w) => d.depositWalletIds.includes(w.id) && d.depositChains.includes(w.chain) && !lanes.some((l) => l.chain === w.chain));
  return named.length > 0 ? Object.fromEntries(named.map((w) => [w.chain, w.id])) : null;
}

/**
 * What a save asks the owner first, and does after: a one-chain strategy that gains a chain needs someone to carry money there. Null:
 * nothing to do. "cancelled": the owner closed the question, and nothing is saved.
 */
async function beforeSave(
  saved: Strategy | undefined,
  input: Pick<StrategyInput, "allocation" | "depositChains">,
  baskets: Basket[],
  secondChain: ReturnType<typeof useSecondChain>,
): Promise<AfterSave | null | "cancelled"> {
  if (!saved) return null;
  if (input.depositChains?.some((c) => !saved.depositChains.includes(c))) return secondChain.carry(saved);
  const { allocation } = input;
  if (!gainsChain(saved, baskets, { strategy: { chain: saved.chain, allocation }, baskets })) return null;
  const ids = allocation.mode === "basket" ? [allocation.basketId] : allocation.basketIds;
  const basket = baskets.find((b) => ids.includes(b.id) && laneShares(b).some((x) => x.chain !== saved.chain));
  return basket ? ((await secondChain.ask([{ strategy: saved, basket }])) ?? "cancelled") : null;
}

/** Whether a new strategy starts with its moves between chains on. An edit never carries the switch, and one chain has nothing to move. */
const startsMoving = (d: StrategyDraft, baskets: Basket[]): boolean => d.depositChains.length > 0 || (d.laneTransfers && spansChains(baskets, d));

/** The saved strategy's chains that only take deposits, given the chains its active basket has tokens on. */
const depositOnlyOf = (s: Strategy, basket: Basket | null | undefined, tokens: ReadonlyMap<ChainKey, number>): ChainKey[] =>
  basket ? s.depositChains.filter((c) => !tokens.has(c)) : [];

interface Proposal extends SuggestedSetting {
  before: StrategyDraft[keyof StrategyDraft];
}
/** The form without the value a suggestion filled in: what the person typed. */
const withoutProposal = (draft: StrategyDraft, p: Proposal | null): StrategyDraft => (p ? { ...draft, [p.draftField]: p.before } : draft);

function Editor({ target, wallets, baskets, strategies, onClose, onRunNow, onFund, onToggle }: Props & { target: SheetTarget }) {
  const t = useT();
  const { locale } = useLocale();
  const editing = target.strategy;
  const copy = target.copy;
  // A duplicate keeps its own draft, so it never takes the place of an unfinished new strategy, or of another duplicate.
  const newId = copy ? `copy-${copy.of.id}` : "new";
  const newBase = copy ? `copy:${strategyBase(copy.of)}` : NEW_BASE;
  const suggested = editing ? target.suggested : undefined;
  const settings = useSettings();
  // A new strategy starts on the owner's default stock pricing policy from Settings (the shared constant while those load).
  const defaultPolicy = settings.data?.defaultPricingPolicy ?? DEFAULT_PRICING_POLICY;
  const initial = useMemo<StrategyDraft>(
    () =>
      editing
        ? draftFromStrategy(editing)
        : (copy?.draft ?? { ...newStrategyDraft(wallets.length === 1 ? (wallets[0]?.id ?? "") : "", defaultPolicy), ...target.seed }),
    [editing, copy, target.seed, wallets, defaultPolicy],
  );
  // An unsaved draft of this strategy (or of a new one) left in this browser. It refills the form on its own only when it was made
  // from the version saved now, the window did not open with values of its own, and it leaves the wallet and the destination of a
  // saved strategy as they are; otherwise the person is asked first.
  const scope = useDraftScope();
  const [stored] = useState(() => loadDraft(scope, "strategy", editing?.id ?? newId, sanitizeStrategyDraft));
  const fresh = stored !== null && stored.base === (editing ? strategyBase(editing) : newBase);
  const routing = Boolean(editing && stored && changesRouting(stored.values, initial));
  const autoRestore = fresh && !(target.seed && !editing) && !routing;
  const [offer, setOffer] = useState<"stale" | "found" | null>(stored && !autoRestore ? (editing && !fresh ? "stale" : "found") : null);
  const [restored, setRestored] = useState(autoRestore);
  /** A saved strategy is switched on and off from its header: a draft never carries that switch. */
  const fromStored = (values: StrategyDraft): StrategyDraft => (editing ? { ...values, enabled: initial.enabled } : values);
  const [draft, setDraft] = useState<StrategyDraft>(() => {
    const start = autoRestore && stored ? fromStored(stored.values) : initial;
    return suggested?.value ? { ...start, [suggested.draftField]: suggested.value } : start;
  });
  // A suggested value is announced until its own field is edited or saved, and never goes into the kept draft: opening a link must not
  // leave a value behind that nobody typed. `before` is what the field held.
  const [proposal, setProposal] = useState<Proposal | null>(() =>
    suggested?.value ? { ...suggested, before: (autoRestore && stored ? fromStored(stored.values) : initial)[suggested.draftField] } : null,
  );
  /** Fields the person has edited: their errors show right away, the rest only after a first Save. */
  const [touched, setTouched] = useState<ReadonlySet<keyof StrategyDraft>>(() => (autoRestore ? changedFields(draft, initial) : new Set()));
  // A duplicate opens on Review, which shows what is no longer valid at once.
  const [attempted, setAttempted] = useState(Boolean(copy));
  const [failedSaves, setFailedSaves] = useState(0);
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState<Strategy | undefined>(editing);
  const [tab, setTab] = useState<HeaderTab>(
    editing && !suggested ? (target.tab === undefined || target.tab === "preview" ? "overview" : target.tab) : "settings",
  );
  const [settingsSection, setSettingsSection] = useState<StrategySettingsSection>(suggested?.section ?? (editing ? "source" : copy ? "review" : "general"));
  // A suggestion chosen inside the open window (Needs attention): only its field changes, every other unsaved edit stays.
  const [shownTarget, setShownTarget] = useState(target);
  if (shownTarget !== target) {
    setShownTarget(target);
    setTab("settings");
    if (suggested) setSettingsSection(suggested.section);
    if (suggested?.value) {
      const kept = withoutProposal(draft, proposal);
      setProposal({ ...suggested, before: kept[suggested.draftField] });
      setDraft({ ...kept, [suggested.draftField]: suggested.value });
    }
  }
  const [previewOpen, setPreviewOpen] = useState(target.tab === "preview");
  const [discarding, setDiscarding] = useState(false);
  const [discardingDraft, setDiscardingDraft] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const save = useSaveStrategy();
  const vault = useVault();
  const overview = useOverview();

  // The form opened before Settings arrived: once they do, a policy nobody chose follows the owner's default.
  const [seededPolicy, setSeededPolicy] = useState(defaultPolicy);
  if (!saved && !copy && seededPolicy !== defaultPolicy) {
    setSeededPolicy(defaultPolicy);
    if (!touched.has("pricingPolicy")) setDraft((d) => (d.pricingPolicy === seededPolicy ? { ...d, pricingPolicy: defaultPolicy } : d));
  }

  // Addresses come from the recovery phrase. While the vault status loads, assume it exists.
  const canDerive = vault.data?.hasSeed ?? vault.isPending;
  const gasTopUp = settings.data?.gasTopUp.enabled ?? false;
  const newAddressChains = useMemo(
    () => (overview.data ? ORDERED_CHAIN_KEYS.filter((k) => overview.data.chains.some((c) => c.key === k && c.enabled)) : MAINNET_KEYS),
    [overview.data],
  );
  const canChooseAddress = !saved;
  const ownAddressOf = (d: StrategyDraft) => canChooseAddress && canDerive && d.addressMode === "new";
  // Until the server says which chains are on, a duplicate keeps the original's: falling back would drop its forward address.
  const newChainOf = (d: StrategyDraft) =>
    newAddressChains.includes(d.newChain) || (copy && !overview.data) ? d.newChain : (newAddressChains[0] ?? d.newChain);
  const chainOf = (d: StrategyDraft) => (ownAddressOf(d) ? newChainOf(d) : wallets.find((w) => w.id === d.walletId)?.chain);
  /** The chain a draft's values name, before falling back to an available one: what a stored forward address was picked on. */
  const namedChainOf = (d: StrategyDraft) => (canChooseAddress && d.addressMode === "new" ? d.newChain : wallets.find((w) => w.id === d.walletId)?.chain);
  // The chain the forward address was picked on. A new strategy's chain can still move without the person touching it (the
  // enabled networks load, a restored draft's network is off now): the address never moves with it to another chain.
  const [forwardChain, setForwardChain] = useState<ChainKey | undefined>(() => namedChainOf(draft));
  const book = useAddressBook();

  // Keep the live status in sync with refetches while the window is open.
  const live = saved ? (strategies.find((s) => s.id === saved.id) ?? saved) : undefined;
  // A saved strategy is switched on and off from its header, not from the form, so that is the state the form goes by.
  const enabled = live ? live.enabled : draft.enabled;

  // What the form shows: the address choice and chain as they are actually available. A new strategy whose payment
  // tokens nobody touched pays with the stablecoins of the chain it ends up on, which can settle after the form opens.
  const ownAddress = ownAddressOf(draft);
  const chain = chainOf(draft);
  // Clears the address during this render, before anything is shown or saved with it ("pick an address" then blocks Save).
  if (!saved && forwardOnChain(draft.forwardTo, forwardChain, chain) !== draft.forwardTo) setDraft((d) => ({ ...d, forwardTo: "" }));
  // A duplicate's payment tokens are the original's: the defaults of a new strategy never replace them.
  const triggersTouched = Boolean(copy) || TRIGGER_KEYS.some((k) => touched.has(k));
  const form: StrategyDraft = {
    ...draft,
    enabled,
    addressMode: ownAddress ? "new" : "existing",
    newChain: newChainOf(draft),
    depositChains: draft.depositChains.filter((c) => c !== chain),
    ...(!saved && !triggersTouched && defaultTriggers(chain)),
  };
  const depositWallet = live ? wallets.find((w) => w.id === live.walletId) : undefined;
  const chainBaskets = useMemo(() => baskets.filter((b) => b.chain === chain), [baskets, chain]);
  // Stock rules only matter when one of the baskets the strategy may buy holds a stock.
  const stocks = classMix(useTokensOnChains(basketTokenRefs(draft, baskets)));
  // The on/off switch lives in the header of a saved strategy, so it is not part of what "unsaved" means there.
  const baseline = saved ? { ...draftFromStrategy(saved), enabled: draft.enabled } : initial;
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  // The baseline seen the way the form is shown, so the section list marks only what the person actually changed.
  const formBaseline: StrategyDraft = {
    ...baseline,
    enabled,
    addressMode: ownAddressOf(baseline) ? "new" : "existing",
    newChain: newChainOf(baseline),
    ...(!saved && !triggersTouched && defaultTriggers(chainOf(baseline))),
  };
  const basketChanged =
    Boolean(saved) &&
    (draft.allocMode !== baseline.allocMode || draft.basketId !== baseline.basketId || draft.rotationBasketIds.join() !== baseline.rotationBasketIds.join());
  const otherPercent = strategies
    .filter((s) => s.walletId === draft.walletId && s.id !== saved?.id && s.enabled)
    .reduce((sum, s) => sum + s.percentBps / 100, 0);
  const pending = save.isPending;
  const ownDraft = withoutProposal(draft, proposal);
  const ownDirty = JSON.stringify(ownDraft) !== JSON.stringify(baseline);
  const autosave = useDraftAutosave({
    scope,
    kind: "strategy",
    id: saved?.id ?? newId,
    base: saved ? strategyBase(saved) : newBase,
    values: ownDraft,
    dirty: ownDirty,
    paused: offer !== null,
    restored: autoRestore ? stored : null,
  });
  // The edit is kept as a draft, so leaving only needs a question when the browser would not keep it.
  const atRisk = dirty && (autosave.status === "failed" || autosave.status === "conflict");
  useUnsavedChanges(atRisk);

  // Inline validation: the same checks as Save, shown for fields the person touched (all of them after a first Save).
  const name = form.name.trim() || autoStrategyName(form, baskets);
  // Second guard: purchases go only to an address saved for this chain, or to the strategy's own saved one on that chain.
  const savedWallet = saved && wallets.find((w) => w.id === saved.walletId);
  const savedForward = saved?.destination.mode === "forward" ? { address: saved.destination.address, chain: savedWallet?.chain } : undefined;
  // The chain families the picked baskets buy on. A forwarding strategy sends to an address of each, saved for every chain of it.
  const pickedIds = draft.allocMode === "basket" ? [draft.basketId] : draft.rotationBasketIds;
  // It keeps the addresses saved for a family it doesn't buy on yet, and takes one a basket's refused save asked for.
  const savedFamilies = saved?.destination.mode === "forward" ? saved.destination.family : undefined;
  const families = deliveryFamilies(
    chain,
    baskets.filter((b) => pickedIds.includes(b.id)),
    target.suggested?.deliverOn
      ? [target.suggested.deliverOn]
      : newAddressChains.filter((c) => {
          const family = addressFamily(c);
          return family !== null && savedFamilies?.[family] !== undefined;
        }),
  );
  const savedOn = (c: ChainKey): SavedForward | undefined => {
    const address = saved ? destinationOn(saved.destination, saved.chain, c) : null;
    return address ? { address, chain: c } : undefined;
  };
  const forwardErrors: DraftErrors = {};
  if (form.destMode === "forward") {
    const checks =
      families.length > 0
        ? families.map((f) => ({
            field: familyField(f),
            chains: f.chains as (ChainKey | undefined)[],
            later: f.later,
            saved: (c: ChainKey | undefined) => (c ? savedOn(c) : undefined),
          }))
        : [{ field: "forwardTo" as const, chains: [chain], later: undefined, saved: () => savedForward }];
    for (const { field, chains, later, saved: savedAt } of checks) {
      const address = form[field].trim();
      const refused = (c: ChainKey | undefined) => !forwardAllowed(address, c, book.data ?? [], savedAt(c));
      // Which chain of a family it will buy on isn't known yet, so an address given in advance is saved for any of them.
      const at = address === "" || (later && !chains.every(refused)) ? -1 : chains.findIndex(refused);
      // The first chain keeps its wording; another chain of the same family says where the address still has to be saved.
      if (at >= 0)
        forwardErrors[field] = at === 0 ? t("strategies.errors.forwardChain") : t("strategies.errors.forwardAlso", { chain: CHAINS[chains[at]!].name });
    }
  }
  const forwardBlocked = Object.keys(forwardErrors).length > 0;
  // A basket a new strategy names but that is gone (deleted since a duplicate's original or a kept draft) is said, not dropped.
  const gone = (id: string) => id !== "" && !chainBaskets.some((b) => b.id === id);
  const goneErrors: DraftErrors = {};
  if (!saved && form.allocMode === "basket" && gone(form.basketId)) goneErrors.basketId = t("strategies.errors.basketGone");
  if (!saved && form.allocMode === "rotation" && form.rotationBasketIds.some(gone)) goneErrors.rotationBasketIds = t("strategies.errors.basketGone");
  const found: DraftErrors = {
    ...buildInput({ ...form, enabled, name }, families, { chain, baskets: chainBaskets, saved }).errors,
    ...forwardErrors,
    ...goneErrors,
  };
  const errors: DraftErrors = attempted
    ? found
    : (Object.fromEntries(Object.entries(found).filter(([k]) => touched.has(k as keyof StrategyDraft))) as DraftErrors);
  const errorCount = Object.keys(errors).length;

  /** Fill the form from a stored draft (the person chose it, or picked the other tab's). */
  function fillFrom(values: StrategyDraft) {
    const next = fromStored(values);
    setDraft(next);
    setProposal(null);
    setForwardChain(namedChainOf(next));
    setTouched(changedFields(next, baseline));
    setRestored(true);
    setFormError(null);
  }

  /** Back to the saved version (or the empty form): the draft is deleted, the server is not touched. */
  function discardDraft() {
    autosave.clear();
    setDraft(baseline);
    setTouched(new Set());
    // Review shows every error, the empty form's too.
    setAttempted(settingsSection === "review");
    setRestored(false);
    setProposal(null);
    setOffer(null);
    setFormError(null);
  }

  function change(patch: Partial<StrategyDraft>) {
    // Editing instead of answering the draft question starts a new draft in its place.
    if (offer) setOffer(null);
    if (proposal && proposal.draftField in patch) setProposal(null);
    const editsTriggers = TRIGGER_KEYS.some((k) => k in patch);
    // An address is picked from the book of the chain the form shows now.
    if ("forwardTo" in patch || "forwardEvm" in patch || "forwardSolana" in patch) setForwardChain(chain);
    setDraft((d) => {
      // The first edit of the payment tokens starts from what the form was showing.
      const next = { ...(editsTriggers && !saved && !triggersTouched ? { ...d, ...defaultTriggers(chainOf(d)) } : d), ...patch };
      // Tokens, baskets and DEX choices belong to one chain; do not carry them across. Payment goes back to the new chain's stablecoins.
      return chainOf(next) !== chainOf(d)
        ? { ...next, basketId: "", rotationBasketIds: [], ...defaultTriggers(chainOf(next)), dex: "auto", forwardTo: "", forwardEvm: "", forwardSolana: "" }
        : next;
    });
    setFormError(null);
    // The "pick at least one" error hangs on triggerMode, so editing any payment field counts as touching it.
    setTouched((prev) => new Set([...prev, ...(Object.keys(patch) as (keyof StrategyDraft)[]), ...(editsTriggers ? (["triggerMode"] as const) : [])]));
  }

  /** A second press while a save is on its way sends nothing (the button only disables on the next render). */
  const submitting = useRef(false);
  const secondChain = useSecondChain();
  async function submit() {
    if (submitting.current) return;
    setFormError(null);
    setAttempted(true);
    const { input } = buildInput({ ...form, enabled, name }, families, { chain, baskets: chainBaskets, saved });
    if (!input || forwardBlocked || Object.keys(goneErrors).length > 0) {
      // The footer says how many fields need attention and the first one takes focus: a toast would only cover the buttons.
      const first = firstInvalidSettingsSection(found);
      if (first) setSettingsSection(first);
      setFailedSaves((n) => n + 1);
      return;
    }
    submitting.current = true;
    try {
      // A second chain reaching a one-chain strategy: who carries money there is stored before the change is.
      const after = await beforeSave(saved, input, baskets, secondChain);
      if (after === "cancelled") return;
      // The server picks the address in the same step that creates the strategy. A wallet chosen by hand is shared only when the form
      // showed that another strategy has it.
      const { walletId, ...rest } = input;
      const wallet = saved
        ? { walletId }
        : ownAddress
          ? {}
          : { walletId, shareWallet: (wallets.find((w) => w.id === walletId)?.use?.strategies.length ?? 1) > 0 };
      const moves = !saved && startsMoving(form, baskets);
      const laneWallets = namedWallets(form, wallets, saved?.lanes ?? []);
      const result = await save.mutateAsync({
        id: saved?.id,
        input: { ...rest, ...wallet, ...(moves && { laneTransfers: true }), ...(laneWallets && { laneWallets }) },
      });
      await after?.(result);
      // Applied: the draft is done with. A failed save keeps it.
      autosave.clear();
      setProposal(null);
      setRestored(false);
      setSaved(result);
      if (!saved) {
        toast.success(t("strategies.dialog.created"), { description: result.name, ...says("glad") });
        setDraft(draftFromStrategy(result));
        setTouched(new Set());
        setAttempted(false);
        // A new strategy needs funding first: show where to send it. Its settings then open as a saved strategy's do.
        setTab("deposit");
        setSettingsSection("source");
      } else {
        toast.success(t("strategies.dialog.updated"), { description: result.name });
        onClose();
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t("strategies.dialog.saveFailed"));
    } finally {
      submitting.current = false;
    }
  }

  // After a failed Save, bring the first problem into view (rows inside Advanced open first, hence the short wait).
  useEffect(() => {
    if (failedSaves === 0) return;
    const timer = window.setTimeout(() => {
      const body = bodyRef.current;
      const el =
        body?.querySelector<HTMLElement>('[aria-invalid="true"]') ??
        body?.querySelector<HTMLElement>('[data-invalid="true"] :is(input, button, select, textarea)') ??
        body?.querySelector<HTMLElement>("[data-strategy-settings-panel]");
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
      el?.focus({ preventScroll: true });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [failedSaves]);

  // Opened on a suggestion: its field is where the owner starts.
  useEffect(() => {
    if (!suggested) return;
    // The stock fields appear once the basket's tokens are known, and what loads above them pushes them down: follow for a moment.
    let ticks = 0;
    const timer = window.setInterval(() => {
      const field = suggested.fieldId ? document.getElementById(suggested.fieldId) : null;
      if (++ticks > 20 || !suggested.fieldId) window.clearInterval(timer);
      const body = bodyRef.current;
      if (!field || !body) return;
      if (document.activeElement !== field) field.focus({ preventScroll: true });
      // Only the body scrolls: scrollIntoView would push the window's own header out of sight, too.
      const at = field.getBoundingClientRect();
      const view = body.getBoundingClientRect();
      body.scrollBy({ top: at.top + at.height / 2 - (view.top + view.height / 2) });
    }, 150);
    const stop = () => window.clearInterval(timer);
    // The person took over: a scroll, a tap or a key ends it.
    for (const type of ["wheel", "pointerdown", "keydown"]) window.addEventListener(type, stop, { once: true });
    return () => {
      stop();
      for (const type of ["wheel", "pointerdown", "keydown"]) window.removeEventListener(type, stop);
    };
  }, [suggested]);

  /** Opens a settings section. Review shows every error at once, as a first Save would. */
  function openSection(section: StrategySettingsSection) {
    bodyRef.current?.scrollTo({ top: 0 });
    if (section === "review") setAttempted(true);
    setSettingsSection(section);
  }
  // Back and Next live in the footer: after one, focus moves to the step it opened.
  const focusStep = useRef<StrategySettingsSection | null>(null);
  useEffect(() => {
    if (focusStep.current !== settingsSection) return;
    focusStep.current = null;
    bodyRef.current?.querySelector<HTMLElement>("[data-strategy-settings-panel]")?.focus({ preventScroll: true });
  }, [settingsSection]);
  const step = saved ? null : wizardNav(settingsSection);
  const walk = (section: StrategySettingsSection) => {
    focusStep.current = section;
    openSection(section);
  };
  /**
   * Back and Next swap into Close and Create in the same place: the second click of a double click would close the window or
   * create the strategy without its review, so a new strategy's footer takes single clicks only.
   */
  const single = (action: () => void) => (event: MouseEvent) => {
    if (!saved && event.detail > 1) return;
    action();
  };

  // A kept draft survives closing: only an edit the browser could not keep asks first.
  const requestClose = () => (atRisk ? setDiscarding(true) : onClose());
  const status = formError ? (
    <p role="alert" className="flex items-start gap-2 text-destructive">
      <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span className="line-clamp-2">{formError}</span>
    </p>
  ) : errorCount > 0 ? (
    <p className="flex items-center gap-2 text-destructive">
      <CircleAlertIcon className="size-4 shrink-0" aria-hidden="true" />
      {t.plural("strategies.dialog.fieldsNeedAttention", errorCount)}
    </p>
  ) : dirty && basketChanged && (live?.state.potUsd ?? 0) > 0 ? (
    // The money already in the pot follows the new basket: what is not bought yet is planned again on save.
    <p className="flex items-start gap-2 text-info">
      <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span className="line-clamp-2">{t("strategies.dialog.replanNotice", { amount: formatUsd(live?.state.potUsd ?? 0) })}</span>
    </p>
  ) : dirty && (autosave.status === "saving" || autosave.status === "saved") ? (
    <DraftStatusLine status={autosave.status} />
  ) : ownDirty ? (
    <p className="flex items-center gap-2 text-muted-foreground">
      <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-primary" />
      {t("strategies.dialog.unsavedChanges")}
    </p>
  ) : saved && !offer && !dirty ? (
    <p className="flex items-center gap-2 text-muted-foreground">
      <CheckIcon className="size-4 shrink-0" aria-hidden="true" />
      {t("strategies.dialog.noUnsavedChanges")}
    </p>
  ) : null;

  const current = live ?? saved;
  const savedDraft = saved ? draftFromStrategy(saved) : undefined;
  const laneTokens = tokensPerChain(
    baskets.filter((b) => (savedDraft ? (savedDraft.allocMode === "basket" ? [savedDraft.basketId] : savedDraft.rotationBasketIds) : []).includes(b.id)),
  );
  const activeBasket = current ? activeBasketOf(current, baskets) : undefined;
  const sharedWith = current ? strategies.filter((o) => o.id !== current.id && o.walletId === current.walletId).length : 0;
  const settingsProps = {
    draft: form,
    baseline: formBaseline,
    errors,
    wallets,
    baskets: chainBaskets,
    chain,
    families,
    otherPercent,
    stocks,
    stockWaits: current?.state.stockWaits ?? [],
    strategy: current ?? undefined,
    canChooseAddress,
    canDeriveAddress: canDerive,
    newAddressChains,
    gasTopUp,
    onChange: change,
    notice: (
      <>
        <DraftNotice
          state={draftNoticeState(offer, restored && dirty, autosave.status)}
          hasSaved={Boolean(saved)}
          changesRouting={routing}
          onUse={() => {
            if (stored) fillFrom(stored.values);
            setOffer(null);
          }}
          onDiscard={discardDraft}
          onKeepMine={autosave.keepMine}
          onTakeOther={() => {
            const other = autosave.takeOther(sanitizeStrategyDraft);
            if (other) fillFrom(other.values);
          }}
        />
      </>
    ),
  };
  return (
    <>
      <StrategyShell
        onOpenChange={(open) => !open && requestClose()}
        tab={tab}
        onTabChange={(v) => {
          bodyRef.current?.scrollTo({ top: 0 });
          setTab(v as HeaderTab);
        }}
        bodyRef={bodyRef}
        header={
          current ? (
            <StrategyHeader
              strategy={current}
              walletLabel={depositWallet?.label ?? t("strategies.list.unknownWallet")}
              onToggle={(on) => onToggle(current, on)}
              onSpend={() => onRunNow(current)}
              {...(onFund && { onFund: () => onFund(current) })}
              draft={dirty || offer !== null}
            />
          ) : (
            <NewStrategyHeader copy={Boolean(copy)} step={settingsSection} />
          )
        }
        footer={
          tab === "settings" ? (
            <SettingsFooter
              status={
                proposal ? (
                  // Beside Save, in every section: this value goes out with it, and nobody typed it.
                  <div className="flex flex-col gap-1">
                    <p data-testid="suggested-setting" className="flex items-start gap-2">
                      <LightbulbIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
                      <span>
                        <span className="font-medium">
                          {t("strategies.suggested.title", {
                            setting: t(proposal.label),
                            from: (proposal.from && localValue(proposal.from, locale)) ?? t("strategies.suggested.none"),
                            value: localValue(proposal.text ?? "", locale),
                          })}
                        </span>{" "}
                        <span className="text-muted-foreground">{t("strategies.suggested.detail")}</span>
                      </span>
                    </p>
                    {status}
                  </div>
                ) : (
                  status
                )
              }
              secondary={
                dirty && (
                  <Button variant="ghost" onClick={() => setDiscardingDraft(true)}>
                    {t("drafts.discard")}
                  </Button>
                )
              }
            >
              {step?.back ? (
                <Button variant="outline" onClick={single(() => step.back && walk(step.back))}>
                  <ArrowLeftIcon data-icon="inline-start" />
                  {t("strategies.wizard.back")}
                </Button>
              ) : (
                <Button variant={saved ? "ghost" : "outline"} onClick={single(requestClose)}>
                  {atRisk ? t("common.cancel") : t("common.close")}
                </Button>
              )}
              {step?.next ? (
                <Button
                  aria-label={t("strategies.form.next", { section: t(sectionLabel(step.next, true)) })}
                  onClick={single(() => step.next && walk(step.next))}
                >
                  {/* A phone has no room for the step's name beside Back; the accessible name keeps it. */}
                  <span className="sm:hidden">{t("strategies.form.nextShort")}</span>
                  <span className="max-sm:hidden">{t("strategies.form.next", { section: t(sectionLabel(step.next, true)) })}</span>
                  <ArrowRightIcon data-icon="inline-end" />
                </Button>
              ) : (
                <Button onClick={single(() => void submit())} loading={pending} disabled={Boolean(saved) && !dirty}>
                  {saved ? t("strategies.dialog.saveChanges") : t("strategies.dialog.create")}
                </Button>
              )}
            </SettingsFooter>
          ) : null
        }
      >
        {current && (
          <>
            <TabsContent value="overview" className="mt-0">
              <StrategyOverview strategy={current} baskets={baskets} previewOpen={previewOpen} onPreviewOpenChange={setPreviewOpen} dirty={dirty} />
            </TabsContent>
            <TabsContent value="deposit" className="mt-0 min-h-full content-center data-[state=active]:grid">
              {current.lanes.length > 0 ? (
                <LaneDeposits
                  lanes={current.lanes}
                  wallets={wallets}
                  gasTopUp={gasTopUp}
                  tokens={(on) => laneTokens.get(on) ?? 0}
                  forwarding={savedDraft?.destMode === "forward" && savedDraft.delivery !== "direct_or_defer"}
                  shares={activeBasket ? laneShares(activeBasket) : []}
                  minDepositUsd={current.minDepositUsd}
                  percentBps={current.percentBps}
                  moves={current.laneTransfers !== false}
                  depositOnly={depositOnlyOf(current, activeBasket, laneTokens)}
                  basket={activeBasket}
                />
              ) : depositWallet ? (
                <DepositAddress
                  wallet={depositWallet}
                  triggerAssets={current.triggerAssets}
                  gasTopUp={gasTopUp}
                  tokens={savedDraft ? basketTokensOf(savedDraft, baskets).length : 0}
                  forwarding={savedDraft?.destMode === "forward" && savedDraft.delivery !== "direct_or_defer"}
                  sharedWith={sharedWith}
                />
              ) : (
                <p className="rounded-2xl border border-dashed p-5 text-sm text-muted-foreground">{t("strategies.deposit.missing")}</p>
              )}
            </TabsContent>
            <TabsContent value="performance" className="mt-0">
              <StrategyPerformance strategy={current} />
            </TabsContent>
          </>
        )}
        <TabsContent value="settings" className="mt-0 h-full">
          <StrategySettingsPanels {...settingsProps} section={settingsSection} onSectionChange={openSection} />
        </TabsContent>
      </StrategyShell>
      {secondChain.dialog}
      <DiscardQuestion about="changes" open={discarding} onOpenChange={setDiscarding} onConfirm={onClose} />
      <DiscardQuestion about="draft" open={discardingDraft} onOpenChange={setDiscardingDraft} onConfirm={discardDraft} />
    </>
  );
}

/** Before what was entered is given up: the changes of a saved strategy, or the draft of a new one. */
function DiscardQuestion({
  about,
  ...props
}: { about: "changes" | "draft" } & Pick<ComponentProps<typeof ConfirmDialog>, "open" | "onOpenChange" | "onConfirm">) {
  const t = useT();
  const draft = about === "draft";
  return (
    <ConfirmDialog
      figure="shrug"
      title={t(draft ? "drafts.discardTitle" : "strategies.dialog.discardTitle")}
      description={t(draft ? "drafts.discardDesc" : "strategies.dialog.discardDesc")}
      confirmLabel={t(draft ? "drafts.discard" : "strategies.dialog.discardConfirm")}
      cancelLabel={t("strategies.dialog.keepEditing")}
      variant="warning"
      {...props}
    />
  );
}
