import { describe, it, expect } from 'vitest';
import { parsePlaywrightList, createTestKey, createFileKey, createSelection } from '../src/parser.js';
import { createTestUnits } from '../src/packer.js';
import { loadDurations, calculateMedianDuration, createEmptyDurations } from '../src/durations.js';
import { computeShardCount, lptPack } from '../src/packer.js';
import type { PlaywrightTest, DurationsFile, TestUnit } from '../src/types.js';

const sampleListOutput = {
  projects: [
    {
      name: 'chromium',
      testFiles: [
        {
          path: 'tests/a.spec.ts',
          tests: [
            { title: ['Suite A', 'test 1'], line: 10, column: 5 },
            { title: ['Suite A', 'test 2'], line: 20, column: 5 },
          ],
        },
        {
          path: 'tests/b.spec.ts',
          tests: [
            { title: ['Suite B', 'test 1'], line: 5, column: 5 },
          ],
        },
      ],
    },
  ],
};

describe('parser', () => {
  it('parses Playwright list output', () => {
    const tests = parsePlaywrightList(JSON.stringify(sampleListOutput));
    expect(tests).toHaveLength(3);
    expect(tests[0]).toEqual({
      project: 'chromium',
      file: 'tests/a.spec.ts',
      line: 10,
      title: ['Suite A', 'test 1'],
      tags: undefined,
    });
  });

  it('creates test key without line number', () => {
    const test: PlaywrightTest = {
      project: 'chromium',
      file: 'tests/a.spec.ts',
      line: 10,
      title: ['Suite', 'test'],
    };
    expect(createTestKey(test)).toBe('chromium|tests/a.spec.ts|Suite > test');
  });

  it('creates file key', () => {
    expect(createFileKey('chromium', 'tests/a.spec.ts')).toBe('chromium|tests/a.spec.ts');
  });

  it('creates selection string', () => {
    const test: PlaywrightTest = {
      project: 'chromium',
      file: 'tests/a.spec.ts',
      line: 10,
      title: ['Suite', 'test'],
    };
    expect(createSelection(test)).toBe('tests/a.spec.ts:10');
  });
});

describe('durations', () => {
  it('creates empty durations', () => {
    const d = createEmptyDurations();
    expect(d.version).toBe(1);
    expect(d.tests).toEqual({});
  });

  it('calculates median duration', () => {
    const durations: DurationsFile = {
      version: 1,
      updatedAt: new Date().toISOString(),
      tests: {
        'a': { ms: 1000, samples: 1 },
        'b': { ms: 2000, samples: 1 },
        'c': { ms: 3000, samples: 1 },
      },
    };
    expect(calculateMedianDuration(durations)).toBe(2000);
  });

  it('calculates median for even count', () => {
    const durations: DurationsFile = {
      version: 1,
      updatedAt: new Date().toISOString(),
      tests: {
        'a': { ms: 1000, samples: 1 },
        'b': { ms: 3000, samples: 1 },
      },
    };
    expect(calculateMedianDuration(durations)).toBe(2000);
  });

  it('returns default 60s for empty durations', () => {
    const durations = createEmptyDurations();
    expect(calculateMedianDuration(durations)).toBe(60000);
  });
});

describe('packer', () => {
  const createDurations = (entries: Record<string, { ms: number; samples: number }>): DurationsFile => ({
    version: 1,
    updatedAt: new Date().toISOString(),
    tests: entries,
  });

  const createUnits = (durations: DurationsFile, mode: 'test' | 'file' = 'test'): TestUnit[] => {
    const tests = parsePlaywrightList(JSON.stringify(sampleListOutput));
    return createTestUnits(tests, durations, mode);
  };

  it('creates test units in test mode', () => {
    const durations = createDurations({
      'chromium|tests/a.spec.ts|Suite A > test 1': { ms: 5000, samples: 1 },
      'chromium|tests/a.spec.ts|Suite A > test 2': { ms: 10000, samples: 1 },
      'chromium|tests/b.spec.ts|Suite B > test 1': { ms: 3000, samples: 1 },
    });
    const units = createUnits(durations, 'test');
    expect(units).toHaveLength(3);
    expect(units[0].durationMs).toBe(5000);
    expect(units[0].isUnknown).toBe(false);
  });

  it('uses median for unknown tests', () => {
    const durations = createDurations({
      'chromium|tests/a.spec.ts|Suite A > test 1': { ms: 5000, samples: 1 },
    });
    const units = createUnits(durations, 'test');
    const unknownUnit = units.find(u => u.title === 'Suite A > test 2');
    expect(unknownUnit?.isUnknown).toBe(true);
    expect(unknownUnit?.durationMs).toBe(5000); // median of known
  });

  it('creates file units in file mode', () => {
    const durations = createDurations({
      'chromium|tests/a.spec.ts|Suite A > test 1': { ms: 5000, samples: 1 },
      'chromium|tests/a.spec.ts|Suite A > test 2': { ms: 10000, samples: 1 },
      'chromium|tests/b.spec.ts|Suite B > test 1': { ms: 3000, samples: 1 },
    });
    const units = createUnits(durations, 'file');
    expect(units).toHaveLength(2); // 2 files
    const aFile = units.find(u => u.file === 'tests/a.spec.ts');
    expect(aFile?.durationMs).toBe(15000); // sum of both tests
  });

  it('computes shard count correctly', () => {
    // 800 min total, 60 min target, 1 worker, 0.8 efficiency
    expect(computeShardCount(800 * 60 * 1000, 60, 1, 0.8, 40)).toBe(17);
    // Cap at maxShards
    expect(computeShardCount(10000 * 60 * 1000, 60, 1, 0.8, 40)).toBe(40);
    // Minimum 1
    expect(computeShardCount(1000, 60, 1, 0.8, 40)).toBe(1);
  });

  it('LPT packs balanced shards', () => {
    const units: TestUnit[] = [
      { key: '1', project: 'p', file: 'f1', durationMs: 100, isUnknown: false, selection: 'f1' },
      { key: '2', project: 'p', file: 'f2', durationMs: 90, isUnknown: false, selection: 'f2' },
      { key: '3', project: 'p', file: 'f3', durationMs: 80, isUnknown: false, selection: 'f3' },
      { key: '4', project: 'p', file: 'f4', durationMs: 70, isUnknown: false, selection: 'f4' },
      { key: '5', project: 'p', file: 'f5', durationMs: 60, isUnknown: false, selection: 'f5' },
      { key: '6', project: 'p', file: 'f6', durationMs: 50, isUnknown: false, selection: 'f6' },
    ];
    const result = lptPack(units, 3);
    expect(result.shards.size).toBe(3);
    // Check all units assigned
    const totalAssigned = Array.from(result.shards.values()).flat().length;
    expect(totalAssigned).toBe(6);
  });

  it('handles one huge test', () => {
    const units: TestUnit[] = [
      { key: 'huge', project: 'p', file: 'huge', durationMs: 10000, isUnknown: false, selection: 'huge' },
      { key: 'small1', project: 'p', file: 's1', durationMs: 100, isUnknown: false, selection: 's1' },
      { key: 'small2', project: 'p', file: 's2', durationMs: 100, isUnknown: false, selection: 's2' },
    ];
    const result = lptPack(units, 2);
    const hugeShard = Array.from(result.shards.entries()).find(([_, units]) =>
      units.some(u => u.key === 'huge')
    );
    expect(hugeShard).toBeDefined();
    // Huge test should be alone in its shard
    expect(hugeShard![1].length).toBe(1);
  });

  it('handles empty list', () => {
    const result = lptPack([], 3);
    expect(result.shards.size).toBe(3);
    expect(result.maxShardMs).toBe(0);
    expect(result.avgShardMs).toBe(0);
  });
});