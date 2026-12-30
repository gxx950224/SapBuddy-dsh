#!/usr/bin/env node
/**
 * 以 packages/sapbuddy-dsh/skills 为唯一真相源，同步技能到 preset/skills 及可选外部目录。
 *
 * 用法：
 *   node scripts/sync-skills.mjs                           # 同步到 preset/skills
 *   node scripts/sync-skills.mjs --check                   # 仅校验 preset/skills 是否漂移
 *   node scripts/sync-skills.mjs --target /path/to/skills  # 同步到 preset/skills + 指定外部目录
 *   node scripts/sync-skills.mjs --check --target /path    # 同时校验外部目录
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const sourceRoot = join(repoRoot, 'packages', 'sapbuddy-dsh', 'skills');
const defaultTarget = join(repoRoot, 'preset', 'skills');

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const extraTargets = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--target' && args[i + 1]) {
    extraTargets.push(resolve(args[++i]));
  }
}
const targets = [defaultTarget, ...extraTargets];

function listFiles(dir, base = dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFiles(full, base));
    } else if (entry.isFile()) {
      out.push(relative(base, full));
    }
  }
  return out.sort();
}

function removeDsStore(dir) {
  let removed = 0;
  if (!existsSync(dir)) return removed;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.name === '.DS_Store') {
      rmSync(full, { force: true });
      removed++;
    } else if (entry.isDirectory()) {
      removed += removeDsStore(full);
    }
  }
  return removed;
}

function removeEmptyDirs(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const full = join(dir, entry.name);
      removeEmptyDirs(full);
      if (readdirSync(full).length === 0) {
        rmSync(full, { recursive: true, force: true });
      }
    }
  }
}

if (!checkOnly) {
  const cleanedSrc = removeDsStore(sourceRoot);
  if (cleanedSrc > 0) console.log(`[clean] removed ${cleanedSrc} .DS_Store from source`);
}

const srcFiles = listFiles(sourceRoot);
const srcSet = new Set(srcFiles);
let hasDrift = false;

for (const targetRoot of targets) {
  const dstFiles = listFiles(targetRoot);
  const dstSet = new Set(dstFiles);

  const toCopy = [];
  const toDelete = [];

  for (const rel of srcFiles) {
    const srcPath = join(sourceRoot, rel);
    const dstPath = join(targetRoot, rel);
    if (!existsSync(dstPath) || !readFileSync(srcPath).equals(readFileSync(dstPath))) {
      toCopy.push(rel);
    }
  }
  for (const rel of dstFiles) {
    if (!srcSet.has(rel)) {
      toDelete.push(rel);
    }
  }

  if (checkOnly) {
    if (toCopy.length > 0 || toDelete.length > 0) {
      hasDrift = true;
      console.error(`[drift] ${targetRoot}: ${toCopy.length} differing/missing, ${toDelete.length} extra`);
      for (const rel of toCopy) console.error(`  ~ ${rel}`);
      for (const rel of toDelete) console.error(`  - ${rel}`);
    } else {
      console.log(`[ok] ${targetRoot} matches source (${srcFiles.length} files)`);
    }
    continue;
  }

  for (const rel of toDelete) {
    rmSync(join(targetRoot, rel), { force: true });
  }
  for (const rel of toCopy) {
    const dstPath = join(targetRoot, rel);
    mkdirSync(dirname(dstPath), { recursive: true });
    copyFileSync(join(sourceRoot, rel), dstPath);
  }
  const cleaned = removeDsStore(targetRoot);
  removeEmptyDirs(targetRoot);

  console.log(
    `[sync] ${targetRoot}: copied ${toCopy.length}, deleted ${toDelete.length}, cleaned .DS_Store ${cleaned} (total ${srcFiles.length} files)`
  );
}

if (checkOnly && hasDrift) {
  process.exit(1);
}
