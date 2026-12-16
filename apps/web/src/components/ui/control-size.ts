/**
 * Heights of the field controls (Input, InputGroup, SelectTrigger) on the scale in src/index.css, so a field and a button of the
 * same size name line up in a row: sm 32, default 36, lg 40, xl 44.
 */
export type ControlSize = "sm" | "default" | "lg" | "xl";

export const CONTROL_HEIGHT: Record<ControlSize, string> = {
  sm: "h-control-dense",
  default: "h-control-compact",
  lg: "h-control-regular",
  xl: "h-control-form",
};
