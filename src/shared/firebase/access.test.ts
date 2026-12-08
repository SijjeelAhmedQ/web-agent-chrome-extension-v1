import { describe, expect, it } from 'vitest';
import type { AppConfig } from '@/shared/types/config';
import type { TaskRecord } from '@/shared/types/history';
import { normalizeConfig } from '@/shared/storage/configStore';
import { allowed, cleanPermissions, DEFAULT_PERMISSIONS, homePage, type Permission } from '@/shared/permissions';
import { configEvents, scrub, scrubStack, statsOf, taskEvent } from './audit';
import { isRemoved } from './sync';

describe('access rights', () => {
  it('a Super Admin may always do everything, even what no one else may', () => {
    const none = { admin: [], controller: [] };
    for (const p of ['page.agents', 'audit.view', 'access.manage', 'branding.edit', 'users.manage'] as Permission[]) expect(allowed('superadmin', none, p)).toBe(true);
  });

  it('an Admin or a Controller only what their role was given', () => {
    const perms = { admin: ['page.users', 'users.manage', 'page.agents'] as Permission[], controller: ['page.agents'] as Permission[] };
    expect(allowed('admin', perms, 'users.manage')).toBe(true);
    expect(allowed('admin', perms, 'agents.edit')).toBe(false);
    expect(allowed('controller', perms, 'page.agents')).toBe(true);
    expect(allowed('controller', perms, 'sites.crawl')).toBe(false);
    expect(allowed(undefined, perms, 'page.agents')).toBe(true);
  });

  it('never gives a Super Admin right, or user management to a Controller, whatever is stored', () => {
    const stored = { admin: ['audit.view', 'access.manage', 'branding.edit', 'page.agents', 'nonsense'], controller: ['users.manage', 'page.users', 'page.agents', 'page.agents'] };
    const clean = cleanPermissions(stored);
    expect(clean.admin).toEqual(['page.agents']);
    expect(clean.controller).toEqual(['page.agents']);
    expect(allowed('admin', stored as never, 'audit.view')).toBe(false);
    expect(allowed('controller', stored as never, 'users.manage')).toBe(false);
  });

  it('before the Super Admin sets anything, everyone may do what they could before', () => {
    expect(cleanPermissions(undefined)).toEqual(DEFAULT_PERMISSIONS);
    expect(cleanPermissions({ admin: 'x' })).toEqual(DEFAULT_PERMISSIONS);
    expect(allowed('controller', DEFAULT_PERMISSIONS, 'sites.crawl')).toBe(true);
    expect(allowed('controller', DEFAULT_PERMISSIONS, 'page.users')).toBe(false);
    expect(allowed('admin', DEFAULT_PERMISSIONS, 'users.manage')).toBe(true);
  });

  it('home is the first page the role may open', () => {
    expect(homePage(() => true, false)).toBe('/models');
    expect(homePage(() => true, true)).toBe('/agents');
    expect(homePage((p) => p === 'page.activity', true)).toBe('/activity');
    expect(homePage(() => false, false)).toBe('/account');
  });
});

describe('the audit log', () => {
  it('keeps no secrets, e-mails or phone numbers, and stays short', () => {
    const s = scrub('key sk-or-v1-abcdefghijklmnopqrstuv for jane.roe@gmail.com on 021 555 0242, token=abcd1234efgh, Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig12345');
    for (const leak of ['sk-or-v1', 'jane.roe@gmail.com', '021 555 0242', 'abcd1234efgh', 'eyJhbGci']) expect(s).not.toContain(leak);
    expect(scrub('x'.repeat(1000)).length).toBeLessThanOrEqual(300);
    expect(scrubStack('Error: x\n at f (chrome-extension://id/a.js?key=sk-abcdefghijklmnop:1:2)')).not.toContain('key=');
  });

  const task = (over: Partial<TaskRecord>): TaskRecord => ({ id: 't1', request: 'order bread', agentId: 'a', agentName: 'General Agent', url: '', site: 'shop.test', title: '', status: 'done', startedAt: 1000, steps: [], ...over }) as TaskRecord;

  it('logs a task once, when it ends — with where it got stuck if it did not finish', () => {
    expect(taskEvent(undefined, task({ status: 'running' }), 0)).toBeNull();
    expect(taskEvent(task({ status: 'done' }), task({ status: 'done' }), 0)).toBeNull();
    // A task that ended before this page opened: not this page's to log.
    expect(taskEvent(undefined, task({ status: 'done', startedAt: 10 }), 100)).toBeNull();
    const e = taskEvent(
      task({ status: 'running' }),
      task({ status: 'failed', error: 'No such button', steps: [{ id: 's', label: 'Clicking “Add”', status: 'failed', startedAt: 2 }] as TaskRecord['steps'] }),
      0,
    );
    expect(e?.[0]).toBe('task');
    expect(e?.[1]).toBe('failed');
    expect(e?.[3]).toMatchObject({ stuckAt: 'Clicking “Add”', error: 'No such button', site: 'shop.test' });
    expect(e?.[4]).toBe('task_t1_failed');
    // A team member's part: the team task says it.
    expect(taskEvent(task({ status: 'running' }), task({ status: 'done', parentId: 'p' }), 0)).toBeNull();
  });

  it('logs what was made, changed and deleted', () => {
    const base = normalizeConfig({}) as AppConfig;
    const agent = { ...base.agents[0], id: 'agent_x', name: 'Shop agent', updatedAt: 1 };
    const made = { ...base, agents: [...base.agents, agent] };
    expect(configEvents(base, made).map((e) => e[1] + ' ' + e[0])).toEqual(['created agent']);
    const renamed = { ...made, agents: made.agents.map((a) => (a.id === 'agent_x' ? { ...a, name: 'Bakery agent', updatedAt: 2 } : a)) };
    expect(configEvents(made, renamed)[0][3]).toMatchObject({ name: 'Bakery agent', was: 'Shop agent' });
    expect(configEvents(renamed, base).map((e) => e[1])).toEqual(['deleted']);
    expect(configEvents(base, base)).toEqual([]);
  });

  it('counts what a user has, without running tasks or team parts', () => {
    const s = statsOf(normalizeConfig({}) as AppConfig, [task({ status: 'done' }), task({ id: 't2', status: 'failed' }), task({ id: 't3', status: 'running' }), task({ id: 't4', status: 'done', parentId: 'p' })]);
    expect(s.tasks).toMatchObject({ total: 2, done: 1, failed: 1, cancelled: 0 });
  });
});

describe('removed activity', () => {
  const t = (id: string, startedAt: number, status: TaskRecord['status'] = 'done') => ({ id, startedAt, status });
  it('is gone everywhere: everything before a "Clear all", and each task removed by itself', () => {
    const r = { before: 500, ids: ['b'] };
    expect(isRemoved(r, t('a', 100))).toBe(true);
    expect(isRemoved(r, t('b', 900))).toBe(true);
    expect(isRemoved(r, t('c', 900))).toBe(false);
  });
  it('never a task still running', () => {
    expect(isRemoved({ before: 500, ids: ['a'] }, t('a', 100, 'running'))).toBe(false);
  });
});
