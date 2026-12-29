#!/usr/bin/env node

import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const SCRIPT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_HOME = process.env.MUSIC_LIKES_SYNC_HOME
  ? path.resolve(process.env.MUSIC_LIKES_SYNC_HOME)
  : SCRIPT_ROOT;

// Explicitly protected runtime state names and prefixes (never delete).
const PROTECTED_DATA_EXACT = new Set([
  'apple.json',
  'qq.json',
  'qq.cookie',
  'qq-auth.json',
  'apple.token',
  'ai.key',
]);

const PROTECTED_DATA_PREFIXES = [
  'auto-sync',
  'sync-policy',
  'sync-preview',
  'sync-backups',
  'mirror-decisions',
  'sync-tombstones',
  'bark',
];

const LEGACY_DATA_DIRS = [
  'write-plan-backups',
];

const LEGACY_DATA_FILES = [
  'write-plan-netease.json',
  'write-runs.json',
  'sync-ai-suggestions.json',
  'sync-ai-run-progress.json',
  'sync-ai-run-result.json',
  'sync-decisions.json',
  'unified-decisions.json',
  'sync-errors.json',
  'ai-suggestions.json',
  'already-liked-before-analysis.json',
  'apple-plan-run-progress.json',
  'liked-write-run-result.json',
  'metadata-enrich-response.json',
  'restore-run-result.json',
  'restore-run.ps1',
  '.decision-test.json',
];

const LEGACY_DATA_FILE_PATTERNS = [
  /^server.*\.log$/u,
  /^tmp-.*\.log$/u,
];

const LEGACY_ROOT_FILE_PATTERNS = [
  /^server\..*\.log$/u,
  /^\.codex-server\..*\.log$/u,
  /^metadata-enrich\..*\.log$/u,
];

const LEGACY_REPORT_FILES = [
  'runtime-qq-login.png',
];

const OPTIONAL_EDGE_PROFILE_DIRS = [
  'apple-edge-profile',
  'qq-edge-profile',
];

const KNOWN_FLAGS = new Set(['--apply', '--include-edge-profiles', '--json', '--help', '-h']);

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  const baseDir = options.homeDir;
  const targets = await discoverTargets(baseDir, {
    includeEdgeProfiles: options.includeEdgeProfiles,
  });

  let totalBytes = 0;
  const items = [];
  for (const target of targets) {
    assertSafeTarget(baseDir, target.absolutePath);
    const sizeBytes = await measurePathBytes(target.absolutePath, target.isDirectory);
    totalBytes += sizeBytes;
    items.push({
      path: target.relativePath,
      type: target.isDirectory ? 'dir' : 'file',
      category: target.category,
      sizeBytes,
      sizeMB: roundMB(sizeBytes),
      deleted: false,
    });
  }

  if (options.apply) {
    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i];
      assertSafeTarget(baseDir, target.absolutePath);
      await fs.rm(target.absolutePath, { recursive: target.isDirectory, force: true });
      items[i].deleted = true;
    }
  }

  const summary = {
    mode: options.apply ? 'apply' : 'dry-run',
    baseDir,
    includeEdgeProfiles: options.includeEdgeProfiles,
    matchedCount: items.length,
    deletedCount: items.filter((item) => item.deleted).length,
    totalBytes,
    totalMB: roundMB(totalBytes),
    items,
  };

  if (options.json) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  printHumanSummary(summary);
}

function parseArgs(argv) {
  let apply = false;
  let includeEdgeProfiles = false;
  let json = false;
  let help = false;
  let homeDir = DEFAULT_HOME;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--home') {
      const value = argv[i + 1];
      if (!value) throw new Error('--home requires a directory path.');
      homeDir = path.resolve(value);
      i += 1;
      continue;
    }
    if (!KNOWN_FLAGS.has(arg)) {
      throw new Error(`Unknown argument: ${arg}. Run with --help for usage.`);
    }
    if (arg === '--apply') apply = true;
    if (arg === '--include-edge-profiles') includeEdgeProfiles = true;
    if (arg === '--json') json = true;
    if (arg === '--help' || arg === '-h') help = true;
  }

  return { apply, includeEdgeProfiles, json, help, homeDir };
}

function printHelp() {
  console.log([
    'Usage: node scripts/cleanup-legacy-data.mjs [options]',
    '',
    'Safely inspect and optionally remove confirmed legacy local files and logs.',
    'Default mode is dry-run (no files are deleted).',
    '',
    'Options:',
    '  --apply                  Delete matched legacy files and directories.',
    '  --include-edge-profiles  Also include legacy browser profiles',
    '                           data/apple-edge-profile and data/qq-edge-profile',
    '                           (only after migrating to V3 pure-HTTP auth).',
    '  --home <dir>             Target runtime directory (defaults to',
    '                           MUSIC_LIKES_SYNC_HOME or repository root).',
    '  --json                   Output structured JSON summary.',
    '  -h, --help               Show this help text.',
  ].join('\n'));
}

async function discoverTargets(baseDir, { includeEdgeProfiles }) {
  const results = [];
  const seen = new Set();

  const pushIfExists = async (relativePath, category, expectDir = null) => {
    const normalizedRel = relativePath.replace(/\\/g, '/');
    if (seen.has(normalizedRel)) return;

    const absolutePath = path.resolve(baseDir, relativePath);
    if (!isWithinDir(baseDir, absolutePath)) return;
    if (isProtectedPath(baseDir, absolutePath)) return;

    const stat = await safeLstat(absolutePath);
    if (!stat) return;
    if (expectDir === true && !stat.isDirectory()) return;
    if (expectDir === false && !stat.isFile()) return;
    // Never follow or remove symlinks pointing elsewhere.
    if (stat.isSymbolicLink()) return;

    seen.add(normalizedRel);
    results.push({
      relativePath: normalizedRel,
      absolutePath,
      category,
      isDirectory: stat.isDirectory(),
    });
  };

  const dataDir = path.join(baseDir, 'data');
  for (const dirName of LEGACY_DATA_DIRS) {
    await pushIfExists(path.posix.join('data', dirName), 'legacy-backup-dir', true);
  }
  for (const fileName of LEGACY_DATA_FILES) {
    await pushIfExists(path.posix.join('data', fileName), 'legacy-data-file', false);
  }

  for (const entry of await safeReaddir(dataDir)) {
    if (!entry.isFile()) continue;
    if (LEGACY_DATA_FILE_PATTERNS.some((pattern) => pattern.test(entry.name))) {
      await pushIfExists(path.posix.join('data', entry.name), 'legacy-data-log', false);
    }
  }

  for (const entry of await safeReaddir(baseDir)) {
    if (!entry.isFile()) continue;
    if (LEGACY_ROOT_FILE_PATTERNS.some((pattern) => pattern.test(entry.name))) {
      await pushIfExists(entry.name, 'legacy-root-log', false);
    }
  }

  for (const fileName of LEGACY_REPORT_FILES) {
    await pushIfExists(path.posix.join('reports', fileName), 'legacy-report-file', false);
  }

  if (includeEdgeProfiles) {
    for (const dirName of OPTIONAL_EDGE_PROFILE_DIRS) {
      await pushIfExists(path.posix.join('data', dirName), 'edge-profile-dir', true);
    }
  }

  return results.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

function isProtectedPath(baseDir, absolutePath) {
  const rel = path.relative(baseDir, absolutePath).replace(/\\/g, '/');
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return true;
  if (!rel.startsWith('data/')) return false;

  const firstSegment = rel.slice('data/'.length).split('/')[0];
  if (PROTECTED_DATA_EXACT.has(firstSegment)) return true;
  return PROTECTED_DATA_PREFIXES.some((prefix) => firstSegment.startsWith(prefix));
}

function assertSafeTarget(baseDir, absolutePath) {
  if (!isWithinDir(baseDir, absolutePath)) {
    throw new Error(`Refusing to touch path outside base directory: ${absolutePath}`);
  }
  if (isProtectedPath(baseDir, absolutePath)) {
    throw new Error(`Refusing to touch protected runtime state: ${absolutePath}`);
  }
}

function isWithinDir(baseDir, targetPath) {
  const rel = path.relative(baseDir, targetPath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

async function safeLstat(targetPath) {
  try {
    return await fs.lstat(targetPath);
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
    throw error;
  }
}

async function safeReaddir(dirPath) {
  try {
    return await fs.readdir(dirPath, { withFileTypes: true });
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return [];
    throw error;
  }
}

async function measurePathBytes(targetPath, isDirectory) {
  if (!isDirectory) {
    const stat = await safeLstat(targetPath);
    return stat ? stat.size : 0;
  }

  let total = 0;
  const stack = [targetPath];
  while (stack.length > 0) {
    const current = stack.pop();
    const entries = await safeReaddir(current);
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push(fullPath);
        continue;
      }
      if (entry.isFile()) {
        const stat = await safeLstat(fullPath);
        if (stat) total += stat.size;
      }
    }
  }
  return total;
}

function roundMB(bytes) {
  return Math.round((bytes / (1024 * 1024)) * 100) / 100;
}

function printHumanSummary(summary) {
  const header = summary.mode === 'apply'
    ? `[cleanup-legacy-data] APPLY complete (${summary.baseDir})`
    : `[cleanup-legacy-data] DRY-RUN (${summary.baseDir})`;
  console.log(header);

  if (summary.items.length === 0) {
    console.log('No confirmed legacy files or directories found.');
    if (!summary.includeEdgeProfiles) {
      console.log('Tip: pass --include-edge-profiles to also inspect legacy browser profiles (data/apple-edge-profile, data/qq-edge-profile).');
    }
    return;
  }

  for (const item of summary.items) {
    const action = item.deleted ? 'DELETED' : 'WOULD DELETE';
    console.log(`  ${action.padEnd(12)} ${item.type.padEnd(4)} ${String(item.sizeMB.toFixed(2)).padStart(8)} MB  ${item.path}`);
  }

  const label = summary.mode === 'apply' ? 'Freed' : 'Estimated reclaimable';
  console.log('');
  console.log(`${label}: ${summary.totalMB.toFixed(2)} MB across ${summary.matchedCount} item(s).`);
  if (summary.mode === 'dry-run') {
    console.log('No files were removed. Re-run with --apply to delete the listed items.');
    if (!summary.includeEdgeProfiles) {
      console.log('Add --include-edge-profiles to also inspect legacy browser profiles (data/apple-edge-profile, data/qq-edge-profile) after migrating to V3 pure-HTTP auth.');
    }
  }
}
