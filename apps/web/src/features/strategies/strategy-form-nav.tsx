import type { FormSection } from "./settings-form-model";

/** The id of a group's element in the form, which the summary rail scrolls to. */
export const sectionId = (section: FormSection) => `strategy-section-${section}`;
