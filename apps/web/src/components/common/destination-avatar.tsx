import type { ReactNode } from "react";
import type { ChainKey, DestinationIcon } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { drawableIcon, GLYPH_ICON, monogram, TONE_CLASS } from "@/lib/destination-icon";
import { cn } from "@/lib/utils";

const SIZE = { xs: 20, sm: 24, md: 32, lg: 40, xl: 48 } as const;
export type DestinationAvatarSize = keyof typeof SIZE;

interface Props {
  /** The saved name: the picture's alt text and, without an icon, its first letter. */
  label: string;
  icon?: DestinationIcon | null | undefined;
  /** Adds the network's logo as a small corner badge, where the chain is not already said next to it. */
  chain?: ChainKey;
  size?: DestinationAvatarSize;
  /** Next to its name the avatar is decoration; alone (a preview) it is announced by the name. */
  decorative?: boolean;
  className?: string;
}

/** A send-to destination's mark: the owner's glyph on its tone, the owner's picture, or the first letter of its name. */
export function DestinationAvatar({ label, icon: raw, chain, size = "md", decorative = true, className }: Props) {
  const icon = drawableIcon(raw);
  const px = SIZE[size];
  const a11y = decorative ? { "aria-hidden": true } : { role: "img", "aria-label": label };
  const shape = "flex size-full items-center justify-center overflow-hidden rounded-[28%]";
  let face: ReactNode;
  if (icon?.kind === "image") {
    face = <img src={icon.data} alt={label} className={cn(shape, "object-cover")} draggable={false} />;
  } else if (icon?.kind === "glyph") {
    const Glyph = GLYPH_ICON[icon.glyph];
    face = (
      <span className={cn(shape, TONE_CLASS[icon.tone])}>
        <Glyph style={{ width: px * 0.55, height: px * 0.55 }} strokeWidth={size === "xs" || size === "sm" ? 2.25 : 2} />
      </span>
    );
  } else {
    face = (
      <span className={cn(shape, TONE_CLASS.neutral, "font-semibold leading-none select-none")} style={{ fontSize: Math.round(px * 0.44) }}>
        {monogram(label)}
      </span>
    );
  }
  const badge = chain ? Math.max(10, Math.round(px * 0.42)) : 0;
  return (
    <span
      data-slot="destination-avatar"
      data-icon-kind={icon?.kind ?? "monogram"}
      className={cn("relative inline-flex shrink-0", className)}
      style={{ width: px, height: px }}
      {...a11y}
    >
      {face}
      {chain && (
        <span className="absolute -right-1 -bottom-1 flex rounded-full bg-background p-px">
          <ChainIcon chain={chain} size={badge} />
        </span>
      )}
    </span>
  );
}
