import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..');
const skillsRoot = join(pkgRoot, 'skills');
const repoRoot = resolve(pkgRoot, '..', '..');

function walkFiles(dir, base = dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, base));
    } else if (entry.isFile()) {
      out.push(relative(base, full));
    }
  }
  return out.sort();
}

const skillDirs = readdirSync(skillsRoot, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort();

test('skills 目录无 .DS_Store 残留且每个技能都有合法 frontmatter', () => {
  const allFiles = walkFiles(skillsRoot);
  const dsStores = allFiles.filter((f) => f.endsWith('.DS_Store'));
  assert.deepEqual(dsStores, [], `发现残留 .DS_Store: ${dsStores.join(', ')}`);
  assert.ok(skillDirs.length >= 14, `期望至少 14 个技能，实际 ${skillDirs.length}`);

  for (const dir of skillDirs) {
    const skillMd = join(skillsRoot, dir, 'SKILL.md');
    assert.ok(existsSync(skillMd), `缺少 ${dir}/SKILL.md`);
    const content = readFileSync(skillMd, 'utf8');
    const fm = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
    assert.ok(fm, `${dir}/SKILL.md 缺少合法 YAML frontmatter`);
    const nameMatch = fm[1].match(/^name:\s*([a-z0-9-]+)\s*$/m);
    assert.ok(nameMatch, `${dir}/SKILL.md frontmatter 缺少 name`);
    assert.equal(nameMatch[1], dir, `${dir}/SKILL.md 的 name 与目录名不一致`);
    assert.match(fm[1], /^description:/m, `${dir}/SKILL.md frontmatter 缺少 description`);
  }
});

test('所有技能 SKILL.md 内的本地相对路径（references/ 与 assets/）均可解析', () => {
  for (const dir of skillDirs) {
    const skillDir = join(skillsRoot, dir);
    const content = readFileSync(join(skillDir, 'SKILL.md'), 'utf8');
    const matches = new Set([
      ...[...content.matchAll(/`((?:references|assets)\/[^`\s)]+)`/g)].map((m) => m[1]),
      ...[...content.matchAll(/\]\(((?:references|assets)\/[^)\s]+)\)/g)].map((m) => m[1]),
    ]);
    for (const rel of matches) {
      if (rel.includes('<') || rel.includes('*')) continue;
      assert.ok(existsSync(join(skillDir, rel)), `${dir}/SKILL.md 引用了不存在的路径: ${rel}`);
    }
  }
});

test('渐进披露体量控制：已拆分的 3 个核心技能主 SKILL.md 保持精简（<= 160 行）', () => {
  for (const name of ['abap-templates', 'sap-abap-skills', 'dev-write']) {
    const lines = readFileSync(join(skillsRoot, name, 'SKILL.md'), 'utf8').split(/\r?\n/).length;
    assert.ok(lines <= 160, `${name}/SKILL.md 过长（${lines} 行），应将大段参考放入 references/`);
  }
});

test('包声明文档中的技能总数与实际技能目录数量一致', () => {
  const count = skillDirs.length;
  const pkgJson = readFileSync(join(pkgRoot, 'package.json'), 'utf8');
  const patchYml = readFileSync(join(pkgRoot, 'cordis.patch.yml'), 'utf8');
  const pkgReadme = readFileSync(join(pkgRoot, 'README.md'), 'utf8');
  assert.match(pkgJson, new RegExp(`${count}\\s*个技能`), 'package.json 技能数不匹配');
  assert.match(patchYml, new RegExp(`${count}\\s*个[\\s\\S]{0,12}技能`), 'cordis.patch.yml 技能数不匹配');
  assert.match(pkgReadme, new RegExp(`${count}\\s*个技能`), 'packages/sapbuddy-dsh/README.md 技能数不匹配');
});

test('monorepo 内 preset/skills 与 packages/sapbuddy-dsh/skills 保持完全一致', (t) => {
  const presetSkills = join(repoRoot, 'preset', 'skills');
  if (!existsSync(presetSkills)) {
    t.skip('非 monorepo 环境，跳过 preset/skills 同步校验');
    return;
  }
  const srcFiles = walkFiles(skillsRoot).filter((f) => !f.endsWith('.DS_Store'));
  const dstFiles = walkFiles(presetSkills).filter((f) => !f.endsWith('.DS_Store'));
  assert.deepEqual(dstFiles, srcFiles, 'preset/skills 文件列表与 packages/sapbuddy-dsh/skills 不一致');
  for (const rel of srcFiles) {
    assert.ok(
      readFileSync(join(skillsRoot, rel)).equals(readFileSync(join(presetSkills, rel))),
      `文件内容漂移: ${rel}`
    );
  }
});
