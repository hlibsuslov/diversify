import { Dialog, DialogContent } from "@/components/ui/dialog";
import { SeedFlow, type SeedFlowMode } from "./seed-flow";

export type { SeedFlowMode };

export function SeedFlowDialog({ mode, onClose }: { mode: SeedFlowMode | null; onClose: () => void }) {
  return (
    <Dialog open={mode !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" onInteractOutside={(e) => e.preventDefault()}>
        {mode && <SeedFlow key={mode} mode={mode} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}
