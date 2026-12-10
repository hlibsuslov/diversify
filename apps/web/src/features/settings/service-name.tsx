import type { LucideIcon } from "lucide-react";
import { serviceIconSrc } from "@/lib/token-check";

/** A third-party service's name with its saved logo (public/services), or a line icon when there is none. Sized like ChainName. */
export function ServiceName({ name, icon: Icon }: { name: string; icon?: LucideIcon }) {
  const src = serviceIconSrc(name);
  return (
    <span className="flex items-center gap-2.5">
      {src ? (
        <img src={src} alt="" draggable={false} className="size-[22px] rounded-md" />
      ) : Icon ? (
        <span className="grid size-[22px] place-items-center text-muted-foreground" aria-hidden="true">
          <Icon className="size-[1.125rem]" />
        </span>
      ) : null}
      {name}
    </span>
  );
}
