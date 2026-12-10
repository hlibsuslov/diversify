import { vi } from "vitest";

type Responder = (url: string) => Response | Promise<Response>;

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** Replaces global fetch; returns the mock so tests can inspect the requested URLs. */
export function mockFetch(responder: Responder) {
  const fn = vi.fn(async (input: string | URL | Request) => responder(String(input)));
  vi.stubGlobal("fetch", fn);
  return fn;
}

export function requestedUrls(fn: ReturnType<typeof mockFetch>): string[] {
  return fn.mock.calls.map(([input]) => String(input));
}

export function errorCollector() {
  const errors: string[] = [];
  return { errors, onError: (message: string) => void errors.push(message) };
}
