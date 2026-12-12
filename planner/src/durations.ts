/**
 * Duration tracking - load, save, and update durations.json using EMA
 */
import * as fs from 'node:fs/promises';
import type { DurationsFile, DurationEntry, TestUnit } from './types.js';

const DURATIONS_VERSION = 1;
const EMA_ALPHA = 0.3; // 0.3 new, 0.7 old
const STALE_DAYS = 30;

/**
 * Load durations.json from file
 */
export async function loadDurations(path: string): Promise<DurationsFile> {
  try {
    const content = await fs.readFile(path, 'utf-8');
    const data = JSON.parse(content) as DurationsFile;
    if (data.version !== DURATIONS_VERSION) {
      console.warn(`Durations file version mismatch (expected ${DURATIONS_VERSION}, got ${data.version}), starting fresh`);
      return createEmptyDurations();
    }
    return data;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return createEmptyDurations();
    }
    throw error;
  }
}

/**
 * Create empty durations file structure
 */
export function createEmptyDurations(): DurationsFile {
  return {
    version: DURATIONS_VERSION,
    updatedAt: new Date().toISOString(),
    tests: {},
  };
}

/**
 * Get duration for a test key, returning median of known durations if missing
 */
export function getDuration(
  durations: DurationsFile,
  key: string,
  medianMs: number
): { durationMs: number; isUnknown: boolean } {
  const entry = durations.tests[key];
  if (entry) {
    return { durationMs: entry.ms, isUnknown: false };
  }
  return { durationMs: medianMs, isUnknown: true };
}

/**
 * Calculate median of known durations
 */
export function calculateMedianDuration(durations: DurationsFile): number {
  const values = Object.values(durations.tests).map(e => e.ms).sort((a, b) => a - b);
  if (values.length === 0) {
    return 60000; // Default 60s if no data
  }
  const mid = Math.floor(values.length / 2);
  const v1 = values[mid - 1] ?? 0;
  const v2 = values[mid] ?? 0;
  return values.length % 2 === 0 ? (v1 + v2) / 2 : v2;
}

/**
 * Update durations with new test results (EMA, only passed tests)
 */
export function updateDurations(
  durations: DurationsFile,
  testResults: Array<{ key: string; durationMs: number; passed: boolean }>
): DurationsFile {
  const updated = { ...durations, tests: { ...durations.tests }, updatedAt: new Date().toISOString() };

  for (const result of testResults) {
    if (!result.passed) continue; // Ignore failed/retried attempts for timing

    const existing = updated.tests[result.key];
    if (existing) {
      // EMA: new = alpha * new + (1 - alpha) * old
      const newMs = Math.round(EMA_ALPHA * result.durationMs + (1 - EMA_ALPHA) * existing.ms);
      updated.tests[result.key] = { ms: newMs, samples: existing.samples + 1 };
    } else {
      updated.tests[result.key] = { ms: result.durationMs, samples: 1 };
    }
  }

  return updated;
}

/**
 * Prune stale entries (not seen in last STALE_DAYS days)
 * Note: This requires tracking lastSeen, which we don't have in current schema.
 * For now, we skip pruning. Can be added by adding lastSeen to DurationEntry.
 */
export function pruneStaleDurations(durations: DurationsFile): DurationsFile {
  // TODO: Add lastSeen field to DurationEntry to enable pruning
  // For now, return unchanged
  return durations;
}

/**
 * Save durations to file
 */
export async function saveDurations(path: string, durations: DurationsFile): Promise<void> {
  await fs.writeFile(path, JSON.stringify(durations, null, 2), 'utf-8');
}

/**
 * Convert merged Playwright JSON report to duration updates
 */
export function extractDurationsFromReport(reportPath: string): Array<{ key: string; durationMs: number; passed: boolean }> {
  // This would parse the merged JSON report
  // For now, return empty - implemented when we have the report format
  return [];
}