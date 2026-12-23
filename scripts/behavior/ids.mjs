/**
 * What is random, or a hash of something random, as a number in the order it first appears: ids (UUIDs), hashes and keys (64 hex digits),
 * secrets, and signed transactions (their hash stays next to them). Two runs that differ only in those are the same behaviour. Token
 * addresses are left alone: a buy of another token is another buy.
 */
const RANDOM =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?<![0-9a-f])(?:0x)?[0-9a-f]{64}(?![0-9a-f])|bytes:[0-9a-f]+|(?<=")ey[A-Za-z0-9+/=]{80,}(?=\\?")|dfy_[A-Za-z0-9_-]+/g;
/** A wallet's address is a hash of its key; the simulator's own tokens and the scenarios' addresses are nearly all one digit. */
const ADDRESS = /(?<![0-9a-f])0x[0-9a-f]{40}(?![0-9a-f])/g;
const isMade = (address) => new Set(address.slice(2)).size > 6;

export function renumber(text) {
  const numbers = new Map();
  const number = (value) => {
    if (!numbers.has(value)) numbers.set(value, `<${numbers.size + 1}>`);
    return numbers.get(value);
  };
  return text.replace(RANDOM, number).replace(ADDRESS, (a) => (isMade(a) ? number(a) : a));
}
