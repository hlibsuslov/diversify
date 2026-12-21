/** Three groups of four hex characters. Only used for a soft hint: the server decides what is valid. */
export const looksLikeSetupCode = (code: string) => /^[0-9a-f]{12}$/i.test(code.replace(/[\s-]/g, ""));

/** The code from the link the server prints at its first start (`…/#setup=1A2B-3C4D-5E6F`), or null. */
export function setupCodeFromHash(hash: string): string | null {
  const code = /^#setup=([0-9a-f-]{12,14})$/i.exec(hash)?.[1];
  return code && looksLikeSetupCode(code) ? code.toUpperCase() : null;
}
