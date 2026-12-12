/**
 * LPT (Longest Processing Time) bin packing for test sharding
 */
import type { TestUnit, PackingResult, DurationsFile, PlaywrightTest, PlannerOptions } from './types.js';
import { createTestKey, createFileKey, createSelection, parsePlaywrightList } from './parser.js';
import { loadDurations, calculateMedianDuration, getDuration } from './durations.js';

/**
 * Convert Playwright tests to TestUnits based on mode
 */
export function createTestUnits(
  tests: PlaywrightTest[],
  durations: DurationsFile,
  mode: 'test' | 'file'
): TestUnit[] {
  const medianMs = calculateMedianDuration(durations);

  if (mode === 'test') {
    return tests.map(test => {
      const key = createTestKey(test);
      const { durationMs, isUnknown } = getDuration(durations, key, medianMs);
      return {
        key,
        project: test.project,
        file: test.file,
        line: test.line,
        title: test.title.join(' > '),
        durationMs,
        isUnknown,
        selection: createSelection(test),
      };
    });
  }

  // File mode: group by project|file, sum durations
  const fileGroups = new Map<string, { tests: PlaywrightTest[]; totalMs: number; unknownCount: number }>();

  for (const test of tests) {
    const fileKey = createFileKey(test.project, test.file);
    const key = createTestKey(test);
    const { durationMs, isUnknown } = getDuration(durations, key, medianMs);

    const existing = fileGroups.get(fileKey);
    if (existing) {
      existing.tests.push(test);
      existing.totalMs += durationMs;
      if (isUnknown) existing.unknownCount++;
    } else {
      fileGroups.set(fileKey, {
        tests: [test],
        totalMs: durationMs,
        unknownCount: isUnknown ? 1 : 0,
      });
    }
  }

  const units: TestUnit[] = [];
  for (const [fileKey, group] of fileGroups) {
    const parts = fileKey.split('|', 2);
    const project = parts[0] ?? '';
    const file = parts[1] ?? '';
    units.push({
      key: fileKey,
      project,
      file,
      durationMs: group.totalMs,
      isUnknown: group.unknownCount > 0,
      selection: file, // In file mode, selection is just the file
    });
  }

  return units;
}

/**
 * Compute number of shards (N) using the sizing formula
 */
export function computeShardCount(
  totalLoadMs: number,
  targetMinutes: number,
  workersPerPod: number,
  efficiency: number,
  maxShards: number
): number {
  const targetMs = targetMinutes * 60 * 1000;
  const n = Math.ceil(totalLoadMs / (targetMs * workersPerPod * efficiency));
  return Math.min(Math.max(n, 1), maxShards);
}

/**
 * LPT bin packing: sort by duration descending, assign to least-loaded shard
 */
export function lptPack(units: TestUnit[], numShards: number): PackingResult {
  // Sort by duration descending
  const sorted = [...units].sort((a, b) => b.durationMs - a.durationMs);

  const shards = new Map<number, TestUnit[]>();
  const shardLoads = new Map<number, number>();

  // Initialize shards
  for (let i = 1; i <= numShards; i++) {
    shards.set(i, []);
    shardLoads.set(i, 0);
  }

  // Assign each unit to the shard with minimum load
  for (const unit of sorted) {
    let minShard = 1;
    let minLoad = shardLoads.get(1)!;

    for (let i = 2; i <= numShards; i++) {
      const load = shardLoads.get(i)!;
      if (load < minLoad) {
        minLoad = load;
        minShard = i;
      }
    }

    shards.get(minShard)!.push(unit);
    shardLoads.set(minShard, minLoad + unit.durationMs);
  }

  // Calculate stats
  const loads = Array.from(shardLoads.values());
  const maxShardMs = Math.max(...loads);
  const avgShardMs = loads.reduce((a, b) => a + b, 0) / loads.length;
  const unknownCount = units.filter(u => u.isUnknown).length;

  return { shards, shardLoads, maxShardMs, avgShardMs, unknownCount };
}

/**
 * Main pack function - orchestrates the full planning process
 */
export async function plan(options: PlannerOptions): Promise<PackingResult & { summary: any; shardsJson: any }> {
  // Load test list
  const listContent = await loadTestList(options.list);
  const tests = parsePlaywrightList(listContent);

  if (tests.length === 0) {
    throw new Error('No tests found in list output');
  }

  // Load durations
  const durations = await loadDurations(options.durations);

  // Create test units
  const units = createTestUnits(tests, durations, options.mode);

  // Compute total load
  const totalLoadMs = units.reduce((sum, u) => sum + u.durationMs, 0);

  // Compute shard count
  const numShards = computeShardCount(
    totalLoadMs,
    options.targetMinutes,
    options.workers,
    options.efficiency,
    options.maxShards
  );

  // Pack
  const packing = lptPack(units, numShards);

  // Build shards.json output
  const shardsJson = buildShardsJson(packing.shards, {
    version: 1,
    commit: await getGitCommit(),
    mode: options.mode,
    workers: options.workers,
    targetMinutes: options.targetMinutes,
    predicted: {
      maxShardMs: packing.maxShardMs,
      avgShardMs: packing.avgShardMs,
      unknownTests: packing.unknownCount,
    },
  });

  const summary = {
    totalTests: units.length,
    totalLoadMs,
    numShards,
    targetMs: options.targetMinutes * 60 * 1000,
    workersPerPod: options.workers,
    efficiency: options.efficiency,
    maxShardMs: packing.maxShardMs,
    avgShardMs: packing.avgShardMs,
    skewRatio: packing.maxShardMs / packing.avgShardMs,
    unknownTests: packing.unknownCount,
    unknownPercent: (packing.unknownCount / units.length) * 100,
  };

  return { ...packing, summary, shardsJson };
}

/**
 * Load test list from file
 */
async function loadTestList(path: string): Promise<string> {
  const fs = await import('node:fs/promises');
  return fs.readFile(path, 'utf-8');
}

/**
 * Get git commit SHA
 */
async function getGitCommit(): Promise<string> {
  try {
    const { execSync } = await import('node:child_process');
    return execSync('git rev-parse HEAD', { encoding: 'utf-8' }).trim();
  } catch {
    return 'unknown';
  }
}

/**
 * Build shards.json structure
 */
function buildShardsJson(shards: Map<number, TestUnit[]>, base: any): any {
  const shardsObj: Record<string, Record<string, string[]>> = {};

  for (const [shardId, units] of shards) {
    const byProject: Record<string, string[]> = {};
    for (const unit of units) {
      const project = unit.project ?? 'unknown';
      if (!byProject[project]) {
        byProject[project] = [];
      }
      byProject[project].push(unit.selection);
    }
    shardsObj[String(shardId)] = byProject;
  }

  return { ...base, shards: shardsObj };
}