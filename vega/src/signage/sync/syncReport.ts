/** Result of a content sync pass -- ready to be reported to the backend dashboard. */
import type { MediaFile } from '../model/mediaFile.ts';

export interface SyncReport {
  alreadyPresent: number;
  downloaded: number;
  failed: MediaFile[];
  /** Could not fit in the storage budget. */
  shortfall: MediaFile[];
  usageBytes: number;
  budgetBytes: number;
}

export function emptyReport(): SyncReport {
  return {
    alreadyPresent: 0,
    downloaded: 0,
    failed: [],
    shortfall: [],
    usageBytes: 0,
    budgetBytes: 0,
  };
}

export function hasShortfall(r: SyncReport): boolean {
  return r.shortfall.length > 0;
}

export function summary(r: SyncReport): string {
  return (
    `present=${r.alreadyPresent}` +
    ` downloaded=${r.downloaded}` +
    ` failed=${r.failed.length}` +
    ` shortfall=${r.shortfall.length}` +
    ` usageMB=${Math.floor(r.usageBytes / (1024 * 1024))}` +
    ` freeBudgetMB=${Math.floor(r.budgetBytes / (1024 * 1024))}`
  );
}
