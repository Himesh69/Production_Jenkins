/**
 * Playwright Test Planner CLI
 * Time-aware parallel test sharding using LPT bin packing
 */
import { Command } from 'commander';
import * as fs from 'node:fs/promises';
import { plan } from './packer.js';
import type { PlannerOptions } from './types.js';

const program = new Command();

program
  .name('pw-planner')
  .description('Time-aware parallel Playwright test planner using LPT bin packing')
  .version('1.0.0')
  .requiredOption('--list <path>', 'Path to Playwright --list --reporter=json output')
  .requiredOption('--durations <path>', 'Path to durations.json')
  .requiredOption('--target-minutes <number>', 'Target wall time in minutes', parseInt)
  .requiredOption('--workers <number>', 'Workers per pod', parseInt)
  .requiredOption('--efficiency <number>', 'Efficiency factor (0-1)', parseFloat)
  .requiredOption('--max-shards <number>', 'Maximum number of shards', parseInt)
  .requiredOption('--mode <test|file>', 'Sharding mode: test or file')
  .requiredOption('--out <path>', 'Output path for shards.json')
  .action(async (options) => {
    const plannerOptions: PlannerOptions = {
      list: options.list,
      durations: options.durations,
      targetMinutes: options.targetMinutes,
      workers: options.workers,
      efficiency: options.efficiency,
      maxShards: options.maxShards,
      mode: options.mode,
      out: options.out,
    };

    try {
      const result = await plan(plannerOptions);

      // Write shards.json
      await fs.writeFile(options.out, JSON.stringify(result.shardsJson, null, 2), 'utf-8');

      // Print summary
      printSummary(result.summary);

      // Exit with error if no tests when expected
      if (result.summary.totalTests === 0) {
        console.error('ERROR: No tests found');
        process.exit(1);
      }

      // Warn on high skew or unknown tests
      if (result.summary.skewRatio > 1.3) {
        console.warn(`WARNING: Shard skew ratio ${result.summary.skewRatio.toFixed(2)} exceeds 1.3`);
      }
      if (result.summary.unknownPercent > 5) {
        console.warn(`WARNING: ${result.summary.unknownPercent.toFixed(1)}% unknown tests (above 5%)`);
      }

    } catch (error) {
      console.error('ERROR:', error instanceof Error ? error.message : error);
      process.exit(1);
    }
  });

program.parse();

function printSummary(summary: any): void {
  console.log('\n=== Planner Summary ===');
  console.log(`Total tests:        ${summary.totalTests}`);
  console.log(`Total load:         ${formatMs(summary.totalLoadMs)}`);
  console.log(`Shards:             ${summary.numShards}`);
  console.log(`Target per shard:   ${formatMs(summary.targetMs)}`);
  console.log(`Workers per pod:    ${summary.workersPerPod}`);
  console.log(`Efficiency:         ${summary.efficiency}`);
  console.log(`Max shard load:     ${formatMs(summary.maxShardMs)}`);
  console.log(`Avg shard load:     ${formatMs(summary.avgShardMs)}`);
  console.log(`Skew ratio:         ${summary.skewRatio.toFixed(2)}`);
  console.log(`Unknown tests:      ${summary.unknownTests} (${summary.unknownPercent.toFixed(1)}%)`);
  console.log('========================\n');
}

function formatMs(ms: number): string {
  const minutes = Math.floor(ms / 60000);
  const seconds = Math.round((ms % 60000) / 1000);
  return `${minutes}m ${seconds}s`;
}