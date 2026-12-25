import { type ReactNode, useRef, useState } from "react";
import { toast } from "sonner";
import { BasketInput, CASH, type Basket } from "@diversify/shared";
import { useBaskets, useSaveBasket } from "@/hooks/use-baskets";
import { useStrategies } from "@/hooks/use-strategies";
import { gainsChain } from "@/features/strategies/lane-model";
import { type AfterSave, useSecondChain } from "@/features/strategies/second-chain";
import { chainShortName } from "@/features/wallets/chain-names";
import { ApiError } from "@/lib/api";
import { useT, type Translate } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { basketPayload, type BasketForm } from "./basket-form";

/** Saving the basket: the checks before it, the second-chain question, the request and what it answers. */
export interface BasketSave {
  /** Why the last save was refused, in words; null when nothing was. */
  error: string | null;
  /** The strategies a refused save comes from; read only while there is an error. */
  errorAbout: ApiError["about"];
  /** Forget the refusal: the form was edited. */
  clearError: () => void;
  /** The request is on its way. */
  saving: boolean;
  /** Check, ask about a second chain, save, close. A second press while a save is on its way sends nothing. */
  submit: () => Promise<void>;
  /** The second-chain question; rendered next to the window. */
  dialog: ReactNode;
}

/** What Save sends, or the words of the first thing that stops it. */
function checked(form: BasketForm, t: Translate): { input: BasketInput } | { problem: string } {
  if (form.rows.some((r) => !r.token)) return { problem: t("baskets.dialog.chooseEveryRow") };
  if (form.rows.every((r) => r.token === CASH)) return { problem: t("baskets.dialog.addOne") };
  if (!form.name.trim()) return { problem: t("baskets.dialog.nameNeeded") };
  const parsed = BasketInput.safeParse(basketPayload(form));
  if (!parsed.success) return { problem: serverText(parsed.error.issues[0]?.message) ?? t("strategies.errors.checkForm") };
  return { input: parsed.data };
}

export function useBasketSave(opts: {
  editing: Basket | undefined;
  form: BasketForm;
  ready: boolean;
  /** After a refused save: bring the field at fault into view. */
  onProblem: () => void;
  /** The save went through: the draft is done with. */
  onSaved: () => void;
  onClose: () => void;
}): BasketSave {
  const { editing, form, ready } = opts;
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const [errorAbout, setErrorAbout] = useState<ApiError["about"]>(null);
  const save = useSaveBasket();
  const baskets = useBaskets();
  const strategies = useStrategies();
  const secondChain = useSecondChain();
  const submitting = useRef(false);

  const fail = (message: string) => {
    setError(message);
    setErrorAbout(null);
    opts.onProblem();
  };

  /** A saved basket's edit may give a strategy its second chain: the owner is asked first. Null: the save is called off. */
  async function askSecondChain(saved: Basket, input: BasketInput): Promise<AfterSave | null | "unread"> {
    const changed = { ...saved, ...input } as Basket;
    // Read afresh: without both lists a second chain would go unnoticed and nobody would be asked.
    const [{ data: all }, { data: list }] = await Promise.all([baskets.refetch({ throwOnError: true }), strategies.refetch({ throwOnError: true })]);
    if (!all || !list) return "unread";
    const changedAll = all.map((b) => (b.id === saved.id ? changed : b));
    const gaining = list.filter((s) => gainsChain(s, all, { strategy: s, baskets: changedAll }));
    return secondChain.ask(gaining.map((strategy) => ({ strategy, basket: changed })));
  }

  async function send(input: BasketInput) {
    let after: AfterSave | null = null;
    if (editing) {
      const answer = await askSecondChain(editing, input);
      if (answer === "unread") return fail(t("baskets.dialog.saveFailed"));
      if (!answer) return;
      after = answer;
    }
    const result = await save.mutateAsync({ id: editing?.id, input });
    await after?.(result);
    // Applied: the draft is done with. A failed save keeps it.
    opts.onSaved();
    toast.success(editing ? t("baskets.dialog.updated") : t("baskets.dialog.created"), { description: input.name });
    if (result.unverified?.length)
      toast.warning(t("baskets.dialog.unverified", { list: result.unverified.map((u) => `${u.symbol} (${chainShortName(u.chain)})`).join(", ") }), {
        description: t("baskets.dialog.unverifiedHint"),
        duration: 20_000,
      });
    opts.onClose();
  }

  async function submit() {
    if (!ready || submitting.current) return;
    setError(null);
    const check = checked(form, t);
    if ("problem" in check) return fail(check.problem);
    submitting.current = true;
    try {
      await send(check.input);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("baskets.dialog.saveFailed"));
      setErrorAbout(err instanceof ApiError ? err.about : null);
    } finally {
      submitting.current = false;
    }
  }

  return { error, errorAbout, clearError: () => setError(null), saving: save.isPending, submit, dialog: secondChain.dialog };
}
