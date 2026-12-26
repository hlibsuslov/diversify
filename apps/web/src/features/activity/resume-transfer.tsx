import { useState } from "react";
import { toast } from "sonner";
import type { BridgeOp } from "@diversify/shared";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { Button } from "@/components/ui/button";
import { chainShortName } from "@/features/wallets/chain-names";
import { useResumeTransfer } from "@/hooks/use-bridges";
import { useT } from "@/lib/i18n";
import { SignedAmount } from "./feed-parts";
import { RouteName } from "./route-name";
import { resumeStep } from "./transfer-model";

/** "Continue" on a transfer of the owner's that stopped (see canResume), confirmed with what moves and what happens next. */
export function ResumeTransfer({ op }: { op: BridgeOp }) {
  const t = useT();
  const resume = useResumeTransfer();
  const [open, setOpen] = useState(false);
  const step = op.resumeState ? resumeStep(op.resumeState) : "finish";
  const chain = chainShortName(step === "send" || step === "check" ? op.sourceChain : op.destChain);
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        {t("activity.transfers.resume.action")}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={t("activity.transfers.resume.title")}
        description={
          <div className="flex flex-col gap-1">
            <p>
              <RouteName op={op} /> · <SignedAmount chain={op.sourceChain} asset={op.sourceAsset} amount={op.amount} sign={null} />
            </p>
            <p>{t(`activity.transfers.resume.next.${step}`, { chain })}</p>
          </div>
        }
        confirmLabel={t("activity.transfers.resume.action")}
        onConfirm={async () => {
          await resume.mutateAsync(op);
          toast.success(t("activity.transfers.resume.done"));
        }}
      />
    </>
  );
}
