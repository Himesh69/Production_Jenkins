#!/usr/bin/env node
/**
 * Durations Updater - extracts per-test durations from merged Playwright JSON report
 * and updates durations.json using EMA (0.7 old, 0.3 new)
 *
 * Usage: node durations-updater.js --input merged-report.json --durations durations.json --out durations.json
 */

import { Command } from 'commander';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

const program = new Command();

program
  .name('durations-updater')
  .description('Update durations.json from Playwright merged JSON report')
  .version('1.0.0')
  .requiredOption('--input <path>', 'Path to merged Playwright JSON report')
  .requiredOption('--durations <path>', 'Path to existing durations.json')
  .requiredOption('--out <path>', 'Output path for updated durations.json')
  .option('--alpha <number>', 'EMA alpha (default: 0.3)', parseFloat, 0.3)
  .action(async (options) => {
    try {
      // Load existing durations
      let durations: DurationsFile;
      try {
        const content = await fs.readFile(options.durations, 'utf-8');
        durations = JSON.parse(content);
      } catch {
        durations = createEmptyDurations();
      }

      // Load merged report
      const reportContent = await fs.readFile(options.input, 'utf-8');
      const report = JSON.parse(reportContent);

      // Extract durations from passed tests only
      const updates: TestDurationUpdate[] = [];
      extractDurations(report, updates);

      // Apply EMA updates
      const updated = applyEmaUpdates(durations, updates, options.alpha);

      // Save
      await fs.writeFile(options.out, JSON.stringify(updated, null, 2), 'utf-8');
      console.log(`Updated durations.json with ${updates.length} test durations`);

    } catch (error) {
      console.error('ERROR:', error instanceof Error ? error.message : error);
      process.exit(1);
    }
  });

program.parse();

// Types
interface DurationsFile {
  version: number;
  updatedAt: string;
  tests: Record<string, DurationEntry>;
}

interface DurationEntry {
  ms: number;
  samples: number;
}

interface TestDurationUpdate {
  key: string;
  durationMs: number;
}

function createEmptyDurations(): DurationsFile {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    tests: {},
  };
}

function createTestKey(project: string, file: string, title: string[]): string {
  return `${project}|${file}|${title.join(' > ')}`;
}

function extractDurations(report: any, updates: TestDurationUpdate[]): void {
  if (!report.suites) return;

  for (const suite of report.suites) {
    extractFromSuite(suite, '', updates);
  }
}

function extractFromSuite(suite: any, projectPrefix: string, updates: TestDurationUpdate[]): void {
  const project = suite.projectName || projectPrefix || 'chromium';

  if (suite.suites) {
    for (const subSuite of suite.suites) {
      extractFromSuite(subSuite, project, updates);
    }
  }

  if (suite.specs) {
    for (const spec of suite.specs) {
      for (const test of spec.tests) {
        if (test.results) {
          for (const result of test.results) {
            // Only use passed tests (not retries, not failures)
            if (result.status === 'passed' && result.duration) {
              const key = createTestKey(project, spec.file, test.title);
              updates.push({
                key,
                durationMs: result.duration,
              });
            }
          }
        }
      }
    }
  }
}

function applyEmaUpdates(
  durations: DurationsFile,
  updates: TestDurationUpdate[],
  alpha: number
): DurationsFile {
  const updated: DurationsFile = {
    ...durations,
    tests: { ...durations.tests },
    updatedAt: new Date().toISOString(),
  };

  for (const update of updates) {
    const existing = updated.tests[update.key];
    if (existing) {
      // EMA: new = alpha * new + (1 - alpha) * old
      const newMs = Math.round(alpha * update.durationMs + (1 - alpha) * existing.ms);
      updated.tests[update.key] = { ms: newMs, samples: existing.samples + 1 };
    } else {
      updated.tests[update.key] = { ms: update.durationMs, samples: 1 };
    }
  }

  return updated;
}