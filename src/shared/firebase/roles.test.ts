import { describe, expect, it } from 'vitest';
import { initialsOf } from '@/ui/components/AccountChip';
import { isRootEmail, managesUsers, roleLabel, rolesFor } from './usernames';

describe('roles', () => {
  it('a Super Admin gives any role, an Admin never Super Admin, a Controller none', () => {
    expect(rolesFor('superadmin')).toEqual(['controller', 'admin', 'superadmin']);
    expect(rolesFor('admin')).toEqual(['controller', 'admin']);
    expect(rolesFor('controller')).toEqual([]);
  });

  it('only Admins and Super Admins manage users', () => {
    expect(managesUsers('superadmin')).toBe(true);
    expect(managesUsers('admin')).toBe(true);
    expect(managesUsers('controller')).toBe(false);
  });

  it('knows the first Super Admin by e-mail, whatever its case', () => {
    expect(isRootEmail(' SijjeelSuperAdmin@yopmail.com ')).toBe(true);
    expect(isRootEmail('sijjeeladmin@yopmail.com')).toBe(false);
    expect(isRootEmail(null)).toBe(false);
  });

  it('names each role', () => {
    expect([roleLabel('superadmin'), roleLabel('admin'), roleLabel('controller'), roleLabel(undefined)]).toEqual(['Super Admin', 'Admin', 'Controller', 'Controller']);
  });
});

describe('the account chip', () => {
  it('shows the first letters of the first and last name', () => {
    expect(initialsOf({ firstName: 'sijjeel', lastName: 'Ahmed', username: 'sijjeelahmedq' }, 'x@y.com')).toBe('SA');
  });
  it('else the username’s, else the e-mail’s first letter', () => {
    expect(initialsOf({ username: 'waleedcontroller' }, 'w@y.com')).toBe('W');
    expect(initialsOf(null, 'feroz@y.com')).toBe('F');
  });
});
