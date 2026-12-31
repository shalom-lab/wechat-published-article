import type { SyncSummary } from "./sync";

export const RECORD_KEY = "wpa-last-record";
export type Mode = "incremental" | "full";
export type SyncRecord = {
  mode: Mode;
  log: string;
  summary?: SyncSummary;
  finishedAt?: number;
  error?: string;
};
