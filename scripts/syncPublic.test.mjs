import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { publishedPath } from './syncPublic.mjs'

test('protects target edits before touching any planned path', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'cynapse-sync-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const source = path.join(root, 'source')
  const target = path.join(root, 'target')
  const git = (repo, ...args) =>
    execFileSync('git', ['-C', repo, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  const put = (repo, name, contents) =>
    writeFileSync(path.join(repo, name), contents)
  for (const repo of [source, target]) {
    mkdirSync(path.join(repo, 'client'), { recursive: true })
    git(repo, 'init', '--quiet')
    put(repo, 'client/edit.txt', repo === source ? 'incoming' : 'base')
    git(repo, 'add', '--force', 'client/edit.txt')
    git(
      repo,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--quiet',
      '-m',
      'fixture',
    )
  }
  put(source, 'client/added.txt', 'incoming')
  git(source, 'add', '--force', 'client/added.txt')
  put(target, 'client/edit.txt', 'staged')
  git(target, 'add', 'client/edit.txt')
  put(target, 'client/edit.txt', 'working')
  put(target, 'client/added.txt', 'untracked')
  mkdirSync(path.join(source, 'scripts'))
  for (const file of ['syncPublic.mjs', 'isMain.mjs']) {
    copyFileSync(
      new URL(file, import.meta.url),
      path.join(source, 'scripts', file),
    )
  }

  const sync = () =>
    spawnSync(
      process.execPath,
      [path.join(source, 'scripts', 'syncPublic.mjs'), '--target', target],
      { encoding: 'utf8' },
    )
  const blocked = sync()
  assert.equal(blocked.status, 1, blocked.stderr)
  assert.match(blocked.stderr, /client\/edit\.txt/)
  assert.match(blocked.stderr, /client\/added\.txt/)
  assert.equal(
    readFileSync(path.join(target, 'client', 'edit.txt'), 'utf8'),
    'working',
  )
  assert.equal(git(target, 'show', ':client/edit.txt'), 'staged')
  assert.equal(
    readFileSync(path.join(target, 'client', 'added.txt'), 'utf8'),
    'untracked',
  )

  git(
    target,
    'restore',
    '--source=HEAD',
    '--staged',
    '--worktree',
    'client/edit.txt',
  )
  rmSync(path.join(target, 'client', 'added.txt'))
  put(target, 'client/local.txt', 'unrelated')
  const allowed = sync()
  assert.equal(allowed.status, 0, allowed.stderr)
  assert.equal(git(target, 'show', ':client/edit.txt'), 'incoming')
  assert.equal(git(target, 'show', ':client/added.txt'), 'incoming')
  assert.equal(
    git(target, 'status', '--porcelain', '--', 'client/local.txt').trim(),
    '?? client/local.txt',
  )
})

// These assertions are the leak guard: widening the include list or narrowing
// the exclusions has to be a deliberate edit that also edits this test.
test('publishes source that the product needs to build', () => {
  for (const file of [
    'client/app/src/main.rs',
    'adapters/vscode/src/extension.ts',
    'protocol/schema.json',
    'course/src/lib.rs',
    'packaging/msix/identity.json',
    'scripts/checkMarkdown.mjs',
    'Cargo.toml',
    'package.json',
    'LICENSE',
    'CHANGELOG.md',
  ]) {
    assert.equal(publishedPath(file), true, file)
  }
})

test('keeps internal documents and assets out of the public tree', () => {
  for (const file of [
    'docs/adr/0001-stack.md',
    'docs/audits/2026-11-23-repository-audit.md',
    'spec.md',
    'GLOSSARY.md',
    'AGENTS.md',
    'skills/cynapse-release/SKILL.md',
    'courses/rust/lesson.json',
    '.githooks/pre-commit',
    '.github/workflows/release.yml',
    'README.md',
    'README.zh-CN.md',
    '.gitignore',
    'adapters/scratch/research/demo-snap-chain.js',
    'packaging/msix/store-submission.md',
  ]) {
    assert.equal(publishedPath(file), false, file)
  }
})
