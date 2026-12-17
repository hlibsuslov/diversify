import { cn } from "cn";
import { Loader2Icon } from "lucide-react";
import { tNow } from "@/lib/i18n";

function Spinner({ className, ...props }: React.ComponentProps<"svg">) {
  return <Loader2Icon data-slot="spinner" role="status" aria-label={tNow("common.loading")} className={cn("size-4 animate-spin", className)} {...props} />;
}

export { Spinner };
