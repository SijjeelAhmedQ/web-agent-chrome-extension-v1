import type { Role } from './firebase/usernames';

/**
 * What each role may do — every page and every button that changes something. A Super Admin may always do everything
 * (no one can lock them out); what an Admin and a Controller may do is the Super Admin's to set (Access page), kept in
 * Firestore `shared/permissions`. A permission the role does not have: its page is not in the menu and its button is
 * not shown at all.
 */

export type Permission =
  // Pages (the menu).
  | 'page.agents'
  | 'page.skills'
  | 'page.tools'
  | 'page.models'
  | 'page.voice'
  | 'page.sites'
  | 'page.preferences'
  | 'page.activity'
  | 'page.cost'
  | 'page.users'
  // Buttons.
  | 'agents.edit'
  | 'skills.edit'
  | 'models.edit'
  | 'sites.edit'
  | 'sites.crawl'
  | 'knowledge.edit'
  | 'activity.export'
  | 'activity.clear'
  | 'users.manage'
  // Super Admin only for now (not given to any other role).
  | 'audit.view'
  | 'access.manage'
  | 'branding.edit';

export interface PermissionInfo {
  key: Permission;
  label: string;
  description: string;
  group: 'Pages' | 'Actions' | 'Super Admin';
  /** May it be given to an Admin or a Controller? (No: Super Admin only.) */
  grantable: boolean;
  /** Only for an Admin (the security rules let only an Admin manage users). */
  adminOnly?: boolean;
}

export const PERMISSIONS: PermissionInfo[] = [
  { key: 'page.agents', label: 'Agents page', description: 'See the Agents page.', group: 'Pages', grantable: true },
  { key: 'page.skills', label: 'Skills page', description: 'See the Skills page.', group: 'Pages', grantable: true },
  { key: 'page.tools', label: 'Tools page', description: 'See the Tools page (switch tools on or off for themselves).', group: 'Pages', grantable: true },
  { key: 'page.models', label: 'Models page', description: 'See the Models page (connections and API keys).', group: 'Pages', grantable: true },
  { key: 'page.voice', label: 'Voice page', description: 'See the Voice settings.', group: 'Pages', grantable: true },
  { key: 'page.sites', label: 'Sites page', description: 'See the Sites page and each site’s knowledge.', group: 'Pages', grantable: true },
  { key: 'page.preferences', label: 'Preferences', description: 'General, Appearance, Agent behavior, Permissions, Privacy and Advanced.', group: 'Pages', grantable: true },
  { key: 'page.activity', label: 'Activity', description: 'See their task history.', group: 'Pages', grantable: true },
  { key: 'page.cost', label: 'Cost', description: 'See what their agents spent.', group: 'Pages', grantable: true },
  { key: 'page.users', label: 'Users', description: 'See the Users page (the users they added).', group: 'Pages', grantable: true, adminOnly: true },
  { key: 'agents.edit', label: 'Create and edit agents', description: 'New agent, edit, delete.', group: 'Actions', grantable: true },
  { key: 'skills.edit', label: 'Create and edit skills', description: 'New skill, edit, delete.', group: 'Actions', grantable: true },
  { key: 'models.edit', label: 'Add model connections', description: 'Add, edit and remove a model connection.', group: 'Actions', grantable: true },
  { key: 'sites.edit', label: 'Create and edit sites', description: 'New site, from a template, import knowledge.', group: 'Actions', grantable: true },
  { key: 'sites.crawl', label: 'Learn a site', description: '“Learn this site” in the side panel (the crawler).', group: 'Actions', grantable: true },
  { key: 'knowledge.edit', label: 'Edit knowledge', description: 'Add, edit and delete knowledge entries by hand.', group: 'Actions', grantable: true },
  { key: 'activity.export', label: 'Export token report', description: 'Download the token report of their tasks.', group: 'Actions', grantable: true },
  { key: 'activity.clear', label: 'Clear history', description: 'Remove a task, or clear all of their history.', group: 'Actions', grantable: true },
  { key: 'users.manage', label: 'Manage users', description: 'Add users, change roles and names, make inactive (only the users they added).', group: 'Actions', grantable: true, adminOnly: true },
  { key: 'audit.view', label: 'Audit log & Overview', description: 'Every user’s activity and what each one has made.', group: 'Super Admin', grantable: false },
  { key: 'access.manage', label: 'Access rights', description: 'Change what each role may do.', group: 'Super Admin', grantable: false },
  { key: 'branding.edit', label: 'Branding', description: 'The extension’s name.', group: 'Super Admin', grantable: false },
];

export const ALL_PERMISSIONS: Permission[] = PERMISSIONS.map((p) => p.key);
const GRANTABLE = new Set(PERMISSIONS.filter((p) => p.grantable).map((p) => p.key));
const ADMIN_ONLY = new Set(PERMISSIONS.filter((p) => p.adminOnly).map((p) => p.key));

/** The roles whose rights the Super Admin sets (a Super Admin has every right). */
export type EditableRole = Exclude<Role, 'superadmin'>;
export const EDITABLE_ROLES: EditableRole[] = ['admin', 'controller'];

export type RolePermissions = Record<EditableRole, Permission[]>;

/** What each role could do before access rights existed: nothing changes until the Super Admin changes it. */
const CONTROLLER_DEFAULT: Permission[] = [
  'page.agents',
  'page.skills',
  'page.tools',
  'page.models',
  'page.voice',
  'page.sites',
  'page.preferences',
  'page.activity',
  'page.cost',
  'agents.edit',
  'skills.edit',
  'models.edit',
  'sites.edit',
  'sites.crawl',
  'knowledge.edit',
  'activity.export',
  'activity.clear',
];
export const DEFAULT_PERMISSIONS: RolePermissions = {
  admin: [...CONTROLLER_DEFAULT, 'page.users', 'users.manage'],
  controller: CONTROLLER_DEFAULT,
};

/** Only known, grantable rights: a stored list can never give a role a Super Admin right. */
export function cleanPermissions(value: unknown): RolePermissions {
  const v = (value ?? {}) as Partial<Record<EditableRole, unknown>>;
  const list = (role: EditableRole) => (Array.isArray(v[role]) ? (v[role] as unknown[]).filter((p): p is Permission => typeof p === 'string' && GRANTABLE.has(p as Permission) && (role === 'admin' || !ADMIN_ONLY.has(p as Permission))) : DEFAULT_PERMISSIONS[role]);
  return { admin: [...new Set(list('admin'))], controller: [...new Set(list('controller'))] };
}

/** May someone of this role do it? A Super Admin: always. */
export function allowed(role: Role | undefined, perms: RolePermissions, key: Permission): boolean {
  if (role === 'superadmin') return true;
  if (!GRANTABLE.has(key) || (role !== 'admin' && ADMIN_ONLY.has(key))) return false;
  return perms[role === 'admin' ? 'admin' : 'controller'].includes(key);
}

/** The first page this role may open (where "/" and an unknown address go). */
export function homePage(can: (p: Permission) => boolean, hasModels: boolean): string {
  if (!hasModels && can('page.models')) return '/models';
  const order: [Permission, string][] = [
    ['page.agents', '/agents'],
    ['page.sites', '/sites'],
    ['page.skills', '/skills'],
    ['page.tools', '/tools'],
    ['page.models', '/models'],
    ['page.activity', '/activity'],
  ];
  return order.find(([p]) => can(p))?.[1] ?? '/account';
}
