import type { Basket } from "@diversify/shared";
import { initialForm, type BasketForm } from "./basket-form";

/** The editor's form for a new basket with everything the original holds, under another name. */
export const copyBasketForm = (basket: Basket, name: string): BasketForm => ({ ...initialForm(basket, undefined), name });
