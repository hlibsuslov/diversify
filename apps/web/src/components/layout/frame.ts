/** The one centered column every screen sits in: header, banners and page content share it. Wide on purpose: the app lives on a desktop. */
export const FRAME = "mx-auto w-full max-w-[1440px] px-4 sm:px-6 lg:px-10";

const COLUMN = "mx-auto flex w-full min-w-0 flex-col gap-6 md:gap-8";

/**
 * The page column inside the frame. Every page picks exactly one; none sets its own max width. The column is centered on the
 * axis of the header tabs, and everything inside it reads from its left edge, with actions at the right end of their line.
 */
export const PAGE = {
  /** Grids and tables (Home, Strategies, Baskets, Tokens, Wallets): more width means more cards or columns. */
  wide: COLUMN,
  /** Settings: the section nav and the 52rem content column, centered as one block. */
  split: `${COLUMN} max-w-[68rem]`,
  /** One list read top to bottom (Activity). */
  feed: `${COLUMN} max-w-[56rem]`,
  /** A sub-page with a back link (Destinations, Security): the same measure as a Settings form. */
  form: `${COLUMN} max-w-[52rem]`,
  /** Prose and numbered steps (Help). */
  narrow: `${COLUMN} max-w-[44rem]`,
} as const;
