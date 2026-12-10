/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Set to "1" to run against the in-memory mock API (dev only). */
  readonly VITE_MOCK?: string;
}
