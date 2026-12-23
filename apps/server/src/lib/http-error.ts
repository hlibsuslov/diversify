import type { ErrorAbout, PlacementMatch } from "@diversify/shared";

/** A refusal in the words and the status the API answers with. */
export class HttpError extends Error {
  status: number;
  code: string;
  /** What the caller (a person or an agent) can do about it, when there is something to do. */
  nextAction: string | null;
  about: ErrorAbout | null;
  /** What an ambiguous request may mean (a placement by symbol). */
  candidates?: PlacementMatch[] | undefined;
  constructor(status: number, code: string, message: string, nextAction: string | null = null, about: ErrorAbout | null = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.nextAction = nextAction;
    this.about = about;
  }
}
