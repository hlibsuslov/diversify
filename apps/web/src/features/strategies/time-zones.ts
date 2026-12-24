import { isTimeZone } from "@diversify/shared";

/**
 * Zones a browser still lists by an old name (Chromium: Europe/Kiev), with today's: the links of the tz database 2026f, file
 * `backward`, for every name of `Intl.supportedValuesOf` that zone.tab no longer has (read 2026-12-24 from the system's tzdata).
 */
const RENAMED: Readonly<Record<string, string>> = {
  "Africa/Asmera": "Africa/Asmara",
  "America/Buenos_Aires": "America/Argentina/Buenos_Aires",
  "America/Catamarca": "America/Argentina/Catamarca",
  "America/Coral_Harbour": "America/Atikokan",
  "America/Cordoba": "America/Argentina/Cordoba",
  "America/Godthab": "America/Nuuk",
  "America/Indianapolis": "America/Indiana/Indianapolis",
  "America/Jujuy": "America/Argentina/Jujuy",
  "America/Louisville": "America/Kentucky/Louisville",
  "America/Mendoza": "America/Argentina/Mendoza",
  "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Rangoon": "Asia/Yangon",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Atlantic/Faeroe": "Atlantic/Faroe",
  "Europe/Kiev": "Europe/Kyiv",
  "Pacific/Enderbury": "Pacific/Kanton",
  "Pacific/Ponape": "Pacific/Pohnpei",
  "Pacific/Truk": "Pacific/Chuuk",
};

/** The zone's name of today, where this browser knows it. */
export function currentName(zone: string): string {
  const now = RENAMED[zone];
  return now && isTimeZone(now) ? now : zone;
}

/** This browser's own time zone. */
export const viewerZone = (): string => currentName(Intl.DateTimeFormat().resolvedOptions().timeZone);

/** Every zone this browser knows, by today's names; `first` lead the list. */
export function zoneNames(first: readonly string[]): string[] {
  const rest = Intl.supportedValuesOf("timeZone").map(currentName);
  return [...new Set([...first, ...rest.sort()])];
}

/** "Kyiv" of "Europe/Kyiv": the zone as people call it. */
export const zoneCity = (zone: string): string => {
  const name = currentName(zone);
  return name.slice(name.lastIndexOf("/") + 1).replaceAll("_", " ");
};
