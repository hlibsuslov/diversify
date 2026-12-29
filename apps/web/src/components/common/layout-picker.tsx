import { useState } from "react";
import { LayoutGridIcon, Grid3x3Icon, ListIcon } from "lucide-react";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { useT } from "@/lib/i18n";

const layouts = { cards: LayoutGridIcon, dense: Grid3x3Icon, list: ListIcon };
export type CardLayout = keyof typeof layouts;

/** Each page remembers its own layout, including the original wallet preference. */
export function useCardLayout(page: "wallet" | "strategy") {
  const key = `diversify-${page}-layout`;
  const [layout, setLayout] = useState<CardLayout>(() => {
    try {
      const saved = localStorage.getItem(key);
      return saved === "dense" || saved === "list" ? saved : "cards";
    } catch {
      return "cards";
    }
  });

  function change(next: CardLayout) {
    setLayout(next);
    try {
      localStorage.setItem(key, next);
    } catch {
      // With storage disabled the choice lasts until the page closes.
    }
  }
  return [layout, change] as const;
}

export function LayoutPicker({ label, value, onChange }: { label: string; value: CardLayout; onChange: (next: CardLayout) => void }) {
  const t = useT();
  return (
    <SegmentedControl
      aria-label={label}
      size="default"
      value={value}
      onValueChange={(next) => {
        if (Object.hasOwn(layouts, next)) onChange(next as CardLayout);
      }}
    >
      {(Object.keys(layouts) as CardLayout[]).map((key) => {
        const Icon = layouts[key];
        const title = t(`common.layout.${key}`);
        return (
          <SegmentedControlItem key={key} value={key} title={title} aria-label={title} className="px-2">
            <Icon aria-hidden="true" />
          </SegmentedControlItem>
        );
      })}
    </SegmentedControl>
  );
}
