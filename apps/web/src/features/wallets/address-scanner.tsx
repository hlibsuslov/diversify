import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ScanLineIcon } from "lucide-react";
import { CHAINS, type ChainKey } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { InputGroupButton } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { useT } from "@/lib/i18n";
import { addressFromText } from "./send-model";

/** The part of the Shape Detection API used here; browsers that lack it simply don't get the button. */
interface QrDetector {
  detect: (source: HTMLVideoElement) => Promise<{ rawValue: string }[]>;
}
interface QrDetectorClass {
  new (options: { formats: string[] }): QrDetector;
  getSupportedFormats?: () => Promise<string[]>;
}
const detectorClass = (): QrDetectorClass | undefined => (globalThis as { BarcodeDetector?: QrDetectorClass }).BarcodeDetector;

/**
 * Whether this browser can read a QR code from the camera: BarcodeDetector with the QR format, a camera API and a secure
 * page. False until that is known, so the scan button appears only where it will work.
 */
export function useCanScanQr(): boolean {
  const [can, setCan] = useState(false);
  useEffect(() => {
    const Detector = detectorClass();
    if (!Detector || !window.isSecureContext || !navigator.mediaDevices?.getUserMedia) return;
    let live = true;
    void (Detector.getSupportedFormats?.() ?? Promise.resolve(["qr_code"])).then((formats) => live && setCan(formats.includes("qr_code"))).catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return can;
}

/** The camera, looking for a QR code that holds an address of `chain`. The stream stops when the code is read or the owner stops. */
export function AddressScanner({ chain, onScan, onStop }: { chain: ChainKey; onScan: (address: string) => void; onStop: () => void }) {
  const t = useT();
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState<"denied" | "wrong" | null>(null);
  const [starting, setStarting] = useState(true);
  // The latest handler without restarting the camera when the parent renders again.
  const found = useEffectEvent(onScan);

  useEffect(() => {
    const Detector = detectorClass();
    if (!Detector) return;
    let live = true;
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const detector = new Detector({ formats: ["qr_code"] });

    async function look() {
      const el = video.current;
      if (!live || !el) return;
      try {
        const [code] = el.readyState >= 2 ? await detector.detect(el) : [];
        if (code) {
          const address = addressFromText(chain, code.rawValue);
          if (address) return found(address);
          setProblem("wrong");
        }
      } catch {}
      timer = setTimeout(() => void look(), 250);
    }

    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: "environment" } })
      .then(async (s) => {
        if (!live) return s.getTracks().forEach((track) => track.stop());
        stream = s;
        if (video.current) {
          video.current.srcObject = s;
          await video.current.play().catch(() => {});
        }
        setStarting(false);
        void look();
      })
      .catch(() => {
        setStarting(false);
        setProblem("denied");
      });

    return () => {
      live = false;
      clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [chain]);

  return (
    <div className="flex flex-col gap-2 rounded-lg border p-3">
      <p className="text-xs text-muted-foreground">{t("wallets.transfer.scanHint")}</p>
      {problem !== "denied" && (
        <div className="relative aspect-video w-full overflow-hidden rounded-md bg-muted">
          <video ref={video} muted playsInline className="size-full object-cover" aria-label={t("wallets.transfer.scanTitle")} />
          {starting && (
            <span className="absolute inset-0 flex items-center justify-center">
              <Spinner />
            </span>
          )}
        </div>
      )}
      {problem === "denied" && <FieldError role="alert">{t("wallets.transfer.scanDenied")}</FieldError>}
      {problem === "wrong" && <FieldError role="alert">{t("wallets.transfer.scanWrong", { chain: CHAINS[chain].name })}</FieldError>}
      <Button type="button" variant="outline" size="sm" className="self-start" onClick={onStop}>
        {t("wallets.transfer.scanStop")}
      </Button>
    </div>
  );
}

/** Scanning, beside Paste inside the address field: an icon whose name says what it does. */
export function ScanButton({ onClick }: { onClick: () => void }) {
  const t = useT();
  return (
    <InputGroupButton size="icon-sm" onClick={onClick} aria-label={t("wallets.transfer.scan")} title={t("wallets.transfer.scan")}>
      <ScanLineIcon />
    </InputGroupButton>
  );
}
