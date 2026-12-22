import { ENGINE } from "./engine";
import { EVENTS } from "./events";
import { FORMS } from "./forms";
import { REFUSALS } from "./refusals";
import type { ServerTextTable } from "./types";

/** Every table; the first match of equal weight wins. A chunk of its own (see loadServerTexts). */
export const SERVER_TEXTS: ServerTextTable = [...REFUSALS, ...ENGINE, ...FORMS, ...EVENTS];
