import { useSyncExternalStore } from 'react';
import type { LiveCypherRecord } from './types';

const MAX_RECORDS = 40;
let records: LiveCypherRecord[] = [];
const listeners = new Set<() => void>();

export function pushCypherRecord(rec: LiveCypherRecord): void {
  records = [rec, ...records].slice(0, MAX_RECORDS);
  for (const listener of listeners) {
    listener();
  }
}

export function clearCypherRecords(): void {
  records = [];
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): LiveCypherRecord[] {
  return records;
}

export function useCypherRecords(): LiveCypherRecord[] {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
