import { CopyIcon, EllipsisVerticalIcon, PencilIcon, Trash2Icon } from "lucide-react";
import type { Basket } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useMenuAction } from "@/hooks/use-menu-action";
import { useT } from "@/lib/i18n";

export interface BasketActionHandlers {
  onEdit: (b: Basket) => void;
  onDelete: (b: Basket) => void;
  onDuplicate: (b: Basket) => void;
}

export function BasketActions({ basket, onEdit, onDelete, onDuplicate }: BasketActionHandlers & { basket: Basket }) {
  const t = useT();
  const { trigger, choose, afterClose } = useMenuAction();
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <Button variant="ghost" size="icon-sm" aria-label={t("baskets.card.edit", { name: basket.name })} onClick={() => onEdit(basket)}>
        <PencilIcon />
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button ref={trigger} variant="ghost" size="icon-sm" aria-label={t("baskets.card.more", { name: basket.name })}>
            <EllipsisVerticalIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" onCloseAutoFocus={afterClose}>
          <DropdownMenuItem onSelect={choose(() => onDuplicate(basket))}>
            <CopyIcon />
            {t("common.duplicate")}
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={choose(() => onDelete(basket))}>
            <Trash2Icon />
            {t("common.delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
