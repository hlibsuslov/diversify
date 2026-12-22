import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "@/lib/api";
import { setLocale } from "@/lib/i18n";

const answer = (status: number, body: unknown) =>
  vi.stubGlobal("fetch", async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status }));
const failure = async (): Promise<ApiError> => {
  try {
    await api.get("/x");
  } catch (err) {
    if (err instanceof ApiError) return err;
  }
  throw new Error("The request went through");
};

afterEach(() => {
  vi.unstubAllGlobals();
  setLocale("en");
});

describe("a refused request", () => {
  it("is told in the panel's language, and keeps the server's code and words", async () => {
    setLocale("uk");
    answer(404, { error: "not_found", message: "Basket not found" });
    expect(await failure()).toMatchObject({
      status: 404,
      code: "not_found",
      message: "Цього кошика вже немає. Оновіть сторінку.",
      original: "Basket not found",
      about: null,
    });
  });

  it("names the strategy whose address is missing, and the network", async () => {
    const about = { strategies: [{ id: "s1", name: "MOVERS1" }], missingAddressOn: "solana" };
    const message = "A strategy that forwards what it buys needs an address for every chain family its basket buys on: add one for Solana";
    setLocale("uk");
    answer(400, { error: "bad_destination", message, about });
    expect(await failure()).toMatchObject({
      message:
        "Кошик використовує стратегія «MOVERS1», вона пересилає куплене, а адреси Solana в неї немає. Додайте адресу в стратегії або створіть окремий кошик для Solana.",
      about,
    });
    // On the strategy's own screen nothing else needs naming.
    answer(400, { error: "bad_destination", message, about: { missingAddressOn: "solana" } });
    expect((await failure()).message).toBe(
      "Кошик купує і в Solana, а адреси для пересилання туди немає. Додайте адресу Solana або залишайте куплене на гаманці стратегії.",
    );
  });

  it("names the strategies of any other object it is about", async () => {
    setLocale("uk");
    answer(409, {
      error: "in_use",
      message: "Strategies use this basket; its network can't change",
      about: {
        strategies: [
          { id: "a", name: "A" },
          { id: "b", name: "B" },
        ],
      },
    });
    expect((await failure()).message).toMatch(/^Тут працюють стратегії: «A», «B»\. /);
  });

  it("introduces words it doesn't know as the server's", async () => {
    setLocale("uk");
    answer(500, { error: "internal", message: "Flux capacitor offline" });
    expect((await failure()).message).toBe("Сервер не виконав запит. Його повідомлення: Flux capacitor offline");
  });

  it("says that the server can't be reached when the answer is not its own", async () => {
    setLocale("uk");
    answer(502, "<html>Bad gateway</html>");
    expect((await failure()).message).toBe("Сервер diversify недоступний.");
  });
});
