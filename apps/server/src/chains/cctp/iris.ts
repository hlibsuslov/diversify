import { z } from "zod";
import { IRIS_HOSTS, type CctpNetwork } from "./config.ts";

/**
 * Circle's attestation service (Iris), read only: transfer fees and the attestation of a burn. Public endpoints, no key.
 *   GET /v2/burn/USDC/fees/{sourceDomain}/{destDomain}   [{ finalityThreshold, minimumFee (basis points) }]
 *   GET /v2/messages/{sourceDomain}?transactionHash=…    { messages: [{ message, attestation, eventNonce, status, … }] }
 * Everything it answers is untrusted input: the message is checked against the burn before it is used (message.ts).
 */

const TIMEOUT_MS = 15_000;

const FeeRows = z.array(z.object({ finalityThreshold: z.number().int(), minimumFee: z.number().min(0) }));
const Messages = z.object({
  messages: z.array(
    z.object({
      message: z.string(),
      attestation: z.string(),
      eventNonce: z.string().optional(),
      status: z.string(),
    }),
  ),
});

export class IrisError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "IrisError";
    this.status = status;
  }
}

export type FetchLike = (
  url: string,
  init?: { signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

export interface Attestation {
  /** pending: not attested yet (the burn has not reached the finality asked for). complete: message and attestation are usable. */
  state: "pending" | "complete";
  message: string | null;
  attestation: string | null;
  nonce: string | null;
}

export class IrisClient {
  private fetchImpl: FetchLike;
  private network: CctpNetwork;
  private baseUrl: string;

  constructor(network: CctpNetwork, opts: { fetch?: FetchLike; baseUrl?: string } = {}) {
    this.network = network;
    this.fetchImpl = opts.fetch ?? ((url, init) => fetch(url, init));
    this.baseUrl = opts.baseUrl ?? IRIS_HOSTS[network];
  }

  private async get(path: string): Promise<{ status: number; body: unknown }> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(`${this.baseUrl}${path}`, { signal: ctl.signal });
      const text = await res.text();
      let body: unknown = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        // A proxy's HTML error page: reported by status below.
      }
      if (res.status === 429) throw new IrisError("Circle's attestation service is rate limiting (429); retry later", 429);
      return { status: res.status, body };
    } catch (err) {
      if (err instanceof IrisError) throw err;
      throw new IrisError(`Circle's attestation service (${this.network}) is unreachable: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Fee in basis points for a transfer at a finality threshold (1000 fast, 2000 standard), or null when Circle lists none for the route. */
  async feeBps(sourceDomain: number, destDomain: number, finalityThreshold: number): Promise<number | null> {
    const { status, body } = await this.get(`/v2/burn/USDC/fees/${sourceDomain}/${destDomain}`);
    if (status === 400 || status === 404) return null;
    if (status !== 200) throw new IrisError(`Fee query answered ${status}`, status);
    const rows = FeeRows.safeParse(body);
    if (!rows.success) throw new IrisError("Fee query answered something unexpected");
    return rows.data.find((r) => r.finalityThreshold === finalityThreshold)?.minimumFee ?? null;
  }

  /** The attestation of the message a burn transaction emitted; "pending" while Circle has not attested it. */
  async attestation(sourceDomain: number, txHash: string): Promise<Attestation> {
    const { status, body } = await this.get(`/v2/messages/${sourceDomain}?transactionHash=${encodeURIComponent(txHash)}`);
    // 404 "Message not found": Circle has not seen the burn yet.
    if (status === 404) return { state: "pending", message: null, attestation: null, nonce: null };
    if (status !== 200) throw new IrisError(`Attestation query answered ${status}`, status);
    const parsed = Messages.safeParse(body);
    if (!parsed.success) throw new IrisError("Attestation query answered something unexpected");
    const first = parsed.data.messages[0];
    if (!first) return { state: "pending", message: null, attestation: null, nonce: null };
    // The attestation field reads "PENDING" until the signature exists.
    if (first.status !== "complete" || !/^0x[0-9a-fA-F]+$/.test(first.attestation)) {
      return { state: "pending", message: null, attestation: null, nonce: null };
    }
    return { state: "complete", message: first.message, attestation: first.attestation, nonce: first.eventNonce ?? null };
  }
}

/** Fee ceiling for a burn, USDC base units: the quoted fee in basis points of the amount, rounded up, plus a margin so a small rise doesn't demote a fast transfer. */
export function maxFeeFor(amount: bigint, feeBps: number, marginBps = 1): bigint {
  const microBps = BigInt(Math.ceil((feeBps + marginBps) * 1_000_000));
  return feeBps === 0 ? 0n : (amount * microBps + 10_000n * 1_000_000n - 1n) / (10_000n * 1_000_000n);
}
