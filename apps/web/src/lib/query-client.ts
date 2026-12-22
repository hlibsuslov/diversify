import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiError } from "./api";
import { tNow } from "./i18n";
import { qk } from "./query-keys";

declare module "@tanstack/react-query" {
  interface Register {
    mutationMeta: { /** Skip the automatic error toast; the caller renders the error itself. */ silent?: boolean };
  }
}

/** A 401 means the session is gone; a 423 means the vault locked. Re-run the gates. */
function handleGateErrors(error: unknown): void {
  if (!(error instanceof ApiError)) return;
  if (error.status === 401) void queryClient.invalidateQueries({ queryKey: qk.session });
  if (error.status === 423) void queryClient.invalidateQueries({ queryKey: qk.vault });
}

export const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({ onError: handleGateErrors }),
  mutationCache: new MutationCache({
    onError: (error, _variables, _onMutateResult, mutation) => {
      handleGateErrors(error);
      // The sign-in screen that replaces the page already says the session ended.
      if (mutation.meta?.silent || (error instanceof ApiError && error.code === "unauthorized")) return;
      toast.error(error instanceof Error ? error.message : tNow("api.somethingWrong"));
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: true,
      retry: (failureCount, error) => !(error instanceof ApiError && error.status >= 400 && error.status < 500) && failureCount < 2,
    },
  },
});
