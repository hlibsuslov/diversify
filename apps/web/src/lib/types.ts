/**
 * Types that @diversify/shared only exposes as zod schemas. They are derived from the schemas,
 * never redefined, so the panel cannot drift from the server contract.
 */
import type { z } from "zod";
import type {
  ApiKey as ApiKeySchema,
  ApiKeyCreated as ApiKeyCreatedSchema,
  ApiKeyScope as ApiKeyScopeSchema,
  BatchPreview as BatchPreviewSchema,
  PotEntry as PotEntrySchema,
  Rebalance as RebalanceSchema,
  RevealedKey as RevealedKeySchema,
  SeedCreate as SeedCreateSchema,
  SeedPhrase as SeedPhraseSchema,
  DepositStatus as DepositStatusSchema,
  EventLevel as EventLevelSchema,
  ExecutionKind as ExecutionKindSchema,
  StrategyPerformance as StrategyPerformanceSchema,
  TokenPage as TokenPageSchema,
} from "@diversify/shared";

export type ApiKey = z.infer<typeof ApiKeySchema>;
export type ApiKeyCreated = z.infer<typeof ApiKeyCreatedSchema>;
export type ApiKeyScope = z.infer<typeof ApiKeyScopeSchema>;
export type DepositStatus = z.infer<typeof DepositStatusSchema>;
export type EventLevel = z.infer<typeof EventLevelSchema>;
export type ExecutionKind = z.infer<typeof ExecutionKindSchema>;
export type StrategyPerformance = z.infer<typeof StrategyPerformanceSchema>;
export type TokenPage = z.infer<typeof TokenPageSchema>;
export type BatchPreview = z.infer<typeof BatchPreviewSchema>;
export type PotEntry = z.infer<typeof PotEntrySchema>;
export type Rebalance = z.infer<typeof RebalanceSchema>;
export type RevealedKey = z.infer<typeof RevealedKeySchema>;
export type SeedCreate = z.infer<typeof SeedCreateSchema>;
export type SeedPhrase = z.infer<typeof SeedPhraseSchema>;
/** Paged list as the server returns it. */
export interface Page<T> {
  items: T[];
  total: number;
}
export type TradingMode = "paper" | "live";
