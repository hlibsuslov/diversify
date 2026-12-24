/** The server's event stream, kept open: a browser gives up on one that was refused (a proxy's 502 while the server restarts). */
export const REOPEN_MIN_MS = 5_000;
export const REOPEN_MAX_MS = 60_000;

export function keepStreamOpen(on: {
  /** `again`: it was open before, so something may have been missed. */
  open: (again: boolean) => void;
  /** `refused`: the browser won't try again by itself; a new stream is opened later. */
  down: (refused: boolean) => void;
  message: (data: string) => void;
}): () => void {
  let source: EventSource;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wait = REOPEN_MIN_MS;
  let missed = false;
  const connect = () => {
    source = new EventSource("/api/stream");
    source.onopen = () => {
      wait = REOPEN_MIN_MS;
      on.open(missed);
      missed = false;
    };
    source.onerror = () => {
      const refused = source.readyState === EventSource.CLOSED;
      missed = true;
      on.down(refused);
      if (!refused) return;
      clearTimeout(timer);
      timer = setTimeout(connect, wait);
      wait = Math.min(REOPEN_MAX_MS, wait * 2);
    };
    source.onmessage = (msg: MessageEvent<string>) => on.message(msg.data);
  };
  connect();
  return () => {
    clearTimeout(timer);
    source.close();
  };
}
