/**
 * Type definitions for the Playwright Test Planner
 */

/** Playwright test from --list --reporter=json */
export interface PlaywrightTest {
  project: string;
  file: string;
  line: number;
  title: string[];
  tags?: string[];
}

/** Duration entry from durations.json */
export interface DurationEntry {
  ms: number;
  samples: number;
}

/** Durations.json structure */
export interface DurationsFile {
  version: number;
  updatedAt: string;
  tests: Record<string, DurationEntry>;
}

/** Shard assignment */
export interface ShardAssignment {
  [shardId: string]: {
    [project: string]: string[]; // "file:line" entries
  };
}

/** Planner output (shards.json) */
export interface ShardsFile {
  version: number;
  commit: string;
  mode: 'test' | 'file';
  workers: number;
  targetMinutes: number;
  predicted: {
    maxShardMs: number;
    avgShardMs: number;
    unknownTests: number;
  };
  shards: ShardAssignment;
}

/** CLI options */
export interface PlannerOptions {
  list: string;
  durations: string;
  targetMinutes: number;
  workers: number;
  efficiency: number;
  maxShards: number;
  mode: 'test' | 'file';
  out: string;
}

/** A test unit for packing (test or file) */
export interface TestUnit {
  key: string;           // project|file|title (for test mode) or project|file (for file mode)
  project: string;
  file: string;
  line?: number;
  title?: string;
  durationMs: number;
  isUnknown: boolean;
  selection: string;     // file:line for test mode, file for file mode
}

/** Packing result */
export interface PackingResult {
  shards: Map<number, TestUnit[]>;
  shardLoads: Map<number, number>;
  maxShardMs: number;
  avgShardMs: number;
  unknownCount: number;
}

/** Summary for display */
export interface PlannerSummary {
  totalTests: number;
  totalLoadMs: number;
  numShards: number;
  targetMs: number;
  workersPerPod: number;
  efficiency: number;
  maxShardMs: number;
  avgShardMs: number;
  skewRatio: number;
  unknownTests: number;
  unknownPercent: number;
}