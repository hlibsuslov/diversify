import { useState } from "react";
import { SplitIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { useT } from "@/lib/i18n";
import type { BasketEditor } from "./use-basket-editor";

/** "Split equally": at once when nothing is pinned, after a question when the split would let pins go. */
export function SplitEqually({ editor, className }: { editor: BasketEditor; className?: string }) {
  const t = useT();
  const [asking, setAsking] = useState(false);
  const pinned = editor.summary.pinnedRows;
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={className}
        onClick={() => (pinned > 0 ? setAsking(true) : editor.split())}
        disabled={editor.rows.length < 2}
      >
        <SplitIcon data-icon="inline-start" />
        {t("baskets.dialog.splitEqually")}
      </Button>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        figure="guest"
        title={t("baskets.dialog.splitTitle")}
        description={t.plural("baskets.dialog.splitUnpins", pinned)}
        confirmLabel={t("baskets.dialog.splitEqually")}
        onConfirm={editor.split}
      />
    </>
  );
}
