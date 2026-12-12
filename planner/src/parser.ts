/**
 * Parser for Playwright --list --reporter=json output
 */
import type { PlaywrightTest } from './types.js';

/** Raw Playwright list output structure */
interface PlaywrightListOutput {
  projects: Array<{
    name: string;
    testFiles: Array<{
      path: string;
      tests: Array<{
        title: string[];
        line: number;
        column: number;
        tags?: string[];
      }>;
    }>;
  }>;
}

/**
 * Parse Playwright --list --reporter=json output into a flat list of tests
 */
export function parsePlaywrightList(jsonText: string): PlaywrightTest[] {
  const data = JSON.parse(jsonText) as PlaywrightListOutput;
  const tests: PlaywrightTest[] = [];

  for (const project of data.projects) {
    for (const testFile of project.testFiles) {
      for (const test of testFile.tests) {
        tests.push({
          project: project.name,
          file: testFile.path,
          line: test.line,
          title: test.title,
          tags: test.tags,
        });
      }
    }
  }

  return tests;
}

/**
 * Create a unique key for a test (project|file|full title)
 * Line numbers are NOT used in the key (they shift)
 */
export function createTestKey(test: PlaywrightTest): string {
  const fullTitle = test.title.join(' > ');
  return `${test.project}|${test.file}|${fullTitle}`;
}

/**
 * Create a key for a file (project|file) - used in file mode
 */
export function createFileKey(project: string, file: string): string {
  return `${project}|${file}`;
}

/**
 * Create the selection string for Playwright CLI (file:line)
 */
export function createSelection(test: PlaywrightTest): string {
  return `${test.file}:${test.line}`;
}