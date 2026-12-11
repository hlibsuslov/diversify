import type { Page } from "@playwright/test";

/** A browser wallet for the sign-in screen: an EIP-1193 provider whose signatures come from the test process. */
export interface TestWallet {
  /** The name the wallet announces; the picker shows it on the wallet's button. */
  name: string;
  address: string;
  /** Answers `personal_sign`: the message arrives as 0x-prefixed hex of its UTF-8 bytes, as the panel sends it. */
  sign: (messageHex: `0x${string}`) => Promise<string>;
}

const ICON = `data:image/svg+xml,${encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 2 2'><circle cx='1' cy='1' r='1'/></svg>")}`;

/**
 * Installs the wallet before any page script runs: `window.ethereum`, and an EIP-6963 announcement, which is how the
 * panel finds wallets (src/features/auth/wallet-discovery.ts): it listens for `eip6963:announceProvider` and asks with
 * `eip6963:requestProvider` once it loads. One wallet per page.
 */
export async function installWallet(page: Page, wallet: TestWallet): Promise<void> {
  await page.exposeFunction("__e2eWalletSign", (messageHex: string) => wallet.sign(messageHex as `0x${string}`));
  await page.addInitScript(
    ({ name, address, icon }) => {
      const failure = (code: number, message: string) => Object.assign(new Error(message), { code });
      const provider = {
        async request({ method, params = [] }: { method: string; params?: unknown[] }): Promise<unknown> {
          switch (method) {
            case "eth_requestAccounts":
            case "eth_accounts":
              return [address];
            case "eth_chainId":
              return "0x1";
            case "wallet_requestPermissions":
              return [{ parentCapability: "eth_accounts" }];
            case "personal_sign": {
              const [message, from] = params as [string, string];
              if (from.toLowerCase() !== address.toLowerCase()) throw failure(4100, `The test wallet has no account ${from}`);
              return (window as unknown as { __e2eWalletSign: (hex: string) => Promise<string> }).__e2eWalletSign(message);
            }
            default:
              throw failure(4200, `The test wallet does not support ${method}`);
          }
        },
        on() {},
        removeListener() {},
      };
      const detail = Object.freeze({ info: Object.freeze({ uuid: `e2e-${name}`, name, icon, rdns: "org.diversify.e2e" }), provider });
      const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail }));
      window.addEventListener("eip6963:requestProvider", announce);
      announce();
      Object.defineProperty(window, "ethereum", { value: provider, configurable: true });
    },
    { name: wallet.name, address: wallet.address, icon: ICON },
  );
}
