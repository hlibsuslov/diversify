import { cn } from "@/lib/utils";

/** The hlixli mark on its own — mountains that spell "hlixli" — in the theme's foreground colour, no tile. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="80 238 1094 610" aria-hidden="true" className={cn("h-6 w-auto shrink-0 fill-foreground", className)}>
          <polygon points="451.76 783.1 607 783.1 607 752.1 504.74 752.1 595.64 590.32 560.08 590.32 451.76 783.1" />
          <polygon points="624.04 539.78 588.48 539.78 570.66 571.5 606.22 571.5 624.04 539.78" />
          <polygon points="852.37 509.57 871.54 541.24 907.77 541.24 888.6 509.57 852.37 509.57" />
          <path d="M863.15,364.18l-87.65,127.82-147.73-240.29-150.52,242.54-42.62-60.53h-.01s-45.43-64.52-45.43-64.52L93.97,833.83h106.9l101.51-165.2c5.45-9.07,13.74-12.72,19.76-14.17,9.91-2.39,19.31-.38,23.86,2.51,13.29,8.43,19.59,26.39,13.3,37.8l-84.43,139.23h36.25l74.82-123.39.24-.4c14.55-25.71,3.75-62.08-23.57-79.41-8.72-5.54-20.11-8.43-31.83-8.38l92.64-150.76,55.46,78.77,148.77-239.72,291.54,474.19h80.55l-18.76-31h-44.46l-143.24-232.99,68.83-100.37,241.75,382.39h-37.67l-147.01-242.86h-36.24l165.78,273.86h111.41l-296.98-469.74ZM183.53,802.83h-33.14l240.12-377.91,13.47,19.14-220.45,358.77Z" />
          <polygon points="847.08 802.92 746.6 643.64 777.48 586.07 758.69 555.51 727.59 613.5 625.01 450.88 588.35 450.88 710.74 644.9 625.96 802.92 393.51 802.92 547.94 539.78 512 539.78 339.37 833.92 644.51 833.92 729.75 675.03 829.98 833.92 1029.4 833.92 1010.64 802.92 847.08 802.92" />
        </svg>
  );
}

/** Full brand name: "hlixli" mark plus the product word. */
export const BRAND = { name: "hlixli", product: "Autobuy" } as const;

/** The animated hlixli logo used while the app loads. Black lines on a transparent background, inverted in dark mode. */
export function BrandLoader({ className }: { className?: string }) {
  return (
    <img
      src="/brand-loop.webp"
      alt=""
      aria-hidden="true"
      draggable={false}
      className={cn("w-[min(70vw,320px)] select-none dark:invert", className)}
    />
  );
}
