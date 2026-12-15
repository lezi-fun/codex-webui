import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSidebarProjects } from '../sidebar-projects.js';

const project = (id: string, ...paths: string[]) => ({id, name: id, roots: paths.map(path => ({path}))});

test('groups a linked worktree with its project without changing the execution directory', async () => {
  const home = mkdtempSync(join(tmpdir(), 'webui-projects-'));
  const main = join(home, 'shop'), tree = join(home, 'worktrees', 'mobile', 'shop');
  const git = (...args: string[]) => execFileSync('git', args, {cwd: home, stdio: 'ignore'});
  try {
    git('init', main);
    git('-C', main, '-c', 'user.email=test@example.org', '-c', 'user.name=Test', 'commit', '--allow-empty', '-m', 'initial');
    git('-C', main, 'worktree', 'add', '--detach', tree);
    const service = createSidebarProjects(async () => ({data: [project('Store', main)]}));
    const threads = [main, tree].map((cwd, id) => ({cwd, id}));
    const grouped = await service.group(threads, home);
    expect(grouped.map(t => t.sidebarProject.name)).toEqual(['Store', 'Store']);
    expect(grouped.map(t => t.cwd)).toEqual([main, tree]);
    expect(threads[1]).not.toHaveProperty('sidebarProject');
  } finally {
    rmSync(home, {recursive: true, force: true});
  }
});

test('groups a worktree by its shared Git directory even when another clone matches its name and origin', async () => {
  const home = mkdtempSync(join(tmpdir(), 'webui-projects-'));
  const shop = join(home, 'shop'), mobile = join(home, 'mobile');
  const tree = join(home, 'worktrees', 'abcd', 'mobile');
  const git = (...args: string[]) => execFileSync('git', args, {cwd: home, stdio: 'ignore'});
  try {
    git('init', 'source');
    git('-C', 'source', '-c', 'user.email=test@example.org', '-c', 'user.name=Test', 'commit', '--allow-empty', '-m', 'initial');
    git('clone', 'source', shop);
    git('clone', 'source', mobile);
    git('-C', shop, 'worktree', 'add', '--detach', tree);
    const service = createSidebarProjects(async () => ({data: [project('Mobile', mobile), project('Shop', shop)]}));
    const [chat] = await service.group([{id: 'chat', cwd: tree}], home);
    expect(chat.sidebarProject.id).toBe('Shop');
    expect(chat.cwd).toBe(tree);
  } finally {
    rmSync(home, {recursive: true, force: true});
  }
});

test('respects explicit assignments, registered worktrees, and projectless chats', async () => {
  const tree = '/home/worktrees/mobile/shop';
  const service = createSidebarProjects(async () => ({data: [project('Store', '/shop', '/second'), project('Mobile', tree)]}));
  const result = await service.group([
    {cwd: tree, projectId: 'Store'}, {cwd: tree}, {cwd: '/second'}, {cwd: '/shop', workspaceKind: 'projectless'},
    {cwd: '/other/shop'}
  ], '/home');
  expect(result.map(t => t.sidebarProject?.id)).toEqual(['Store', 'Mobile', 'Store', undefined, undefined]);
});

test('matches repository-relative project roots and caches metadata across list polls', async () => {
  let reads = 0, requests = 0;
  const service = createSidebarProjects(async (_, {cursor}) => {
    requests++;
    return cursor ? {data: [project('UI', '/shop/ui')]} : {data: [project('Store', '/shop')], nextCursor: 'next'};
  }, async path => {
    reads++;
    return {common: path.includes('other') ? '/different' : '/shared', folder: 'shop', subdir: path.endsWith('/ui') ? 'ui' : ''};
  });
  const threads = ['mobile/shop/ui', 'mobile/shop/ui', 'other/shop'].map((path, id) => ({id, cwd: '/home/worktrees/'+path}));
  for (let i = 0; i < 2; i++) {
    const grouped = await service.group(threads, '/home');
    expect(grouped.map(t => t.sidebarProject?.id)).toEqual(['UI', 'UI', undefined]);
  }
  expect(reads).toBe(4);
  expect(requests).toBe(2);
  service.invalidate();
  await service.group(threads, '/home');
  expect(requests).toBe(4);
});

test('keeps directory grouping when the app server lacks project/list', async () => {
  const threads = [{cwd: '/home/worktrees/topic/shop'}];
  const service = createSidebarProjects(async () => { throw new Error('unsupported'); });
  expect(await service.group(threads, '/home')).toEqual(threads);
});

test('uses origin for a managed checkout and keeps the last match if it is removed', async () => {
  const home = '/home', cwd = '/home/worktrees/temp/shop';
  const service = createSidebarProjects(async () => ({data: [project('Shop', '/shop')]}), async path =>
    path.endsWith('deleted') ? null : {origin: 'example/shop', common: path, subdir: '', folder: 'shop'});
  const [first] = await service.group([{id: 'one', cwd}], home);
  expect(first.sidebarProject.id).toBe('Shop');
  const [missing, other] = await service.group([
    {id: 'one', cwd: cwd+'/deleted'}, {id: 'two', cwd: cwd+'/deleted'}
  ], home);
  expect(missing.sidebarProject.id).toBe('Shop');
  expect(other.sidebarProject).toBeUndefined();
});

test('prefers the main checkout, then a registered sibling worktree, then a matching origin', async () => {
  const home = '/home', cwd = '/home/worktrees/topic/shop';
  const main = project('Main', '/store');
  const sibling = project('Sibling', '/home/worktrees/mobile/shop');
  const clone = project('Clone', '/shop');
  const readRepo = async (path: string) => ({
    common: path === '/shop' ? '/shop/.git' : '/store/.git',
    origin: 'example/shop', folder: path.split('/').at(-1), subdir: ''
  });
  for (const [data, expected] of [
    [[sibling], 'Sibling'],
    [[clone, sibling], 'Sibling'],
    [[clone, sibling, main], 'Main'],
    [[clone], 'Clone']
  ] as const) {
    const service = createSidebarProjects(async () => ({data}), readRepo);
    const [chat] = await service.group([{id: 'chat', cwd}], home);
    expect(chat.sidebarProject.id).toBe(expected);
    expect(chat.cwd).toBe(cwd);
  }
});

test('leaves ambiguous sibling projects ungrouped and excludes managed roots from origin fallback', async () => {
  const data = [project('A', '/home/worktrees/a/shop'), project('B', '/home/worktrees/b/shop')];
  const service = createSidebarProjects(async () => ({data}), async path => ({
    common: path.includes('/clone/') ? '/clone/.git' : '/shop/.git',
    origin: 'example/shop', folder: 'shop', subdir: ''
  }));
  const threads = ['topic', 'clone'].map(id => ({id, cwd: '/home/worktrees/'+id+'/shop'}));
  expect(await service.group(threads, '/home')).toEqual(threads);
});
