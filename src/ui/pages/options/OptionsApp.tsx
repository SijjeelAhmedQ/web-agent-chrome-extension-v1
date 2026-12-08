import { Drawer, Segmented, Tooltip } from 'antd';
import {
  Globe,
  Activity,
  Blocks,
  Bot,
  Cpu,
  KeySquare,
  LayoutDashboard,
  Lock,
  Menu,
  Mic,
  Monitor,
  Moon,
  Palette,
  PenLine,
  ScrollText,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Terminal,
  UserRound,
  Users,
  Wallet,
  Wrench,
} from 'lucide-react';
import { useEffect, useState, type ReactElement } from 'react';
import { HashRouter, NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { RestoreBanner } from './RestoreBanner';
import type { ThemeMode } from '@/shared/types/config';
import { homePage, type Permission } from '@/shared/permissions';
import { useAppDispatch, useAppSelector } from '@/store';
import { configActions } from '@/store/configSlice';
import { BrandMark } from '../../components/Brand';
import { useAppName } from '../../hooks/useAppName';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { ActivityPage } from './ActivityPage';
import { AgentsPage } from './AgentsPage';
import { CostPage } from './CostPage';
import { ModelsPage } from './ModelsPage';
import { AdvancedPage, AppearancePage, BehaviorPage, GeneralPage, PermissionsPage, PrivacyPage } from './PreferencePages';
import { KnowledgeBaseDetailPage } from './KnowledgeBasesPage';
import { SiteDetailPage, SitesPage } from './SitesPage';
import { SkillsPage } from './SkillsPage';
import { ToolsPage } from './ToolsPage';
import { VoicePage } from './VoicePage';
import { AccountPage, AdminPage } from './AccountPages';
import { BrandingPage } from './BrandingPage';
import { AccessPage } from './AccessPage';
import { AuditPage, OverviewPage } from './OverviewPage';
import { useAccount, useCan } from '../../hooks/useAccount';

/** A menu item, and the right that shows it (null: everyone — the Account page). */
interface NavItem {
  to: string;
  label: string;
  icon: typeof Bot;
  perm: Permission | null;
}

const NAV: { group: string; items: NavItem[] }[] = [
  {
    group: 'Extension base',
    items: [
      { to: '/agents', label: 'Agents', icon: Bot, perm: 'page.agents' },
      { to: '/skills', label: 'Skills', icon: Sparkles, perm: 'page.skills' },
      { to: '/tools', label: 'Tools', icon: Wrench, perm: 'page.tools' },
      { to: '/models', label: 'Models', icon: Cpu, perm: 'page.models' },
      { to: '/voice', label: 'Voice', icon: Mic, perm: 'page.voice' },
    ],
  },
  { group: 'Site base', items: [{ to: '/sites', label: 'Sites', icon: Globe, perm: 'page.sites' }] },
  {
    group: 'Preferences',
    items: [
      { to: '/general', label: 'General', icon: SlidersHorizontal, perm: 'page.preferences' },
      { to: '/appearance', label: 'Appearance', icon: Palette, perm: 'page.preferences' },
      { to: '/behavior', label: 'Agent behavior', icon: Blocks, perm: 'page.preferences' },
      { to: '/permissions', label: 'Permissions', icon: ShieldCheck, perm: 'page.preferences' },
      { to: '/privacy', label: 'Privacy', icon: Lock, perm: 'page.preferences' },
      { to: '/advanced', label: 'Advanced', icon: Terminal, perm: 'page.preferences' },
    ],
  },
  {
    group: 'History',
    items: [
      { to: '/activity', label: 'Activity', icon: Activity, perm: 'page.activity' },
      { to: '/cost', label: 'Cost', icon: Wallet, perm: 'page.cost' },
    ],
  },
  {
    group: 'Account',
    items: [
      { to: '/account', label: 'Account', icon: UserRound, perm: null },
      { to: '/admin', label: 'Users', icon: Users, perm: 'page.users' },
    ],
  },
  {
    group: 'Super Admin',
    items: [
      { to: '/overview', label: 'Overview', icon: LayoutDashboard, perm: 'audit.view' },
      { to: '/audit', label: 'Audit log', icon: ScrollText, perm: 'audit.view' },
      { to: '/access', label: 'Access rights', icon: KeySquare, perm: 'access.manage' },
      { to: '/branding', label: 'Branding', icon: PenLine, perm: 'branding.edit' },
    ],
  },
];

/** May the signed-in user open this menu item? Users: an admin with the right. */
function useMayOpen(): (perm: Permission | null, to?: string) => boolean {
  const account = useAccount();
  const can = useCan();
  return (perm, to) => perm === null || (can(perm) && (to !== '/admin' || !!account?.admin));
}

function ThemeSwitch() {
  const theme = useAppSelector((s) => s.config.config.settings.theme);
  const dispatch = useAppDispatch();
  return (
    <Segmented<ThemeMode>
      size="small"
      value={theme}
      onChange={(v) => dispatch(configActions.updateSettings({ theme: v }))}
      options={[
        { value: 'system', label: <Tooltip title="Match system"><Monitor size={14} aria-label="System theme" /></Tooltip> },
        { value: 'light', label: <Tooltip title="Light"><Sun size={14} aria-label="Light theme" /></Tooltip> },
        { value: 'dark', label: <Tooltip title="Dark"><Moon size={14} aria-label="Dark theme" /></Tooltip> },
      ]}
    />
  );
}

function NavList({ compact, onNavigate }: { compact: boolean; onNavigate?: () => void }) {
  const hydrated = useAppSelector((s) => s.config.hydrated);
  const providers = useAppSelector((s) => s.config.config.providers.length);
  // Only the pages the user's role may see: the rest are not in the menu at all.
  const mayOpen = useMayOpen();
  const nav = NAV.map((g) => ({ ...g, items: g.items.filter((i) => mayOpen(i.perm, i.to)) })).filter((g) => g.items.length);
  return (
    <nav className="sidebar-nav">
      {nav.map((g) => (
        <div className="nav-group" key={g.group}>
          <div className="nav-group-label">{g.group}</div>
          {g.items.map(({ to, label, icon: Icon }) => {
            const link = (
              <NavLink key={to} to={to} onClick={onNavigate} aria-label={label} className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
                <Icon size={17} aria-hidden />
                <span className="nav-label">{label}</span>
                {to === '/models' && hydrated && providers === 0 && <span className="nav-dot" aria-label="Needs setup" />}
              </NavLink>
            );
            return compact ? (
              <Tooltip key={to} title={label} placement="right" mouseEnterDelay={0.2}>
                {link}
              </Tooltip>
            ) : (
              link
            );
          })}
        </div>
      ))}
    </nav>
  );
}

/** Phone: a top bar with the section name and a menu button that opens the navigation. */
function MobileBar({ onMenu }: { onMenu: () => void }) {
  const app = useAppName();
  return (
    <header className="mobile-bar">
      <button type="button" className="icon-btn" aria-label="Open menu" onClick={onMenu}>
        <Menu size={20} />
      </button>
      <BrandMark size={26} />
      <span className="mobile-title">{app}</span>
      <span className="mobile-sub">Configuration</span>
    </header>
  );
}

function Shell() {
  const app = useAppName();
  const hydrated = useAppSelector((s) => s.config.hydrated);
  const providers = useAppSelector((s) => s.config.config.providers.length);
  const version = typeof chrome !== 'undefined' && chrome.runtime?.getManifest ? chrome.runtime.getManifest().version : 'dev';
  // A phone held sideways is wide but short: it gets the phone layout (top bar + menu) too.
  const phone = useMediaQuery('(max-width: 767px), (max-height: 599px)');
  const rail = useMediaQuery('(min-width: 768px) and (max-width: 1099px) and (min-height: 600px)');
  const [menuOpen, setMenuOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => setMenuOpen(false), [pathname]);
  const can = useCan();
  const mayOpen = useMayOpen();
  const home = homePage(can, providers > 0);
  // A page the role may not see is not reachable by its address either: it goes to the first page they may see.
  const guard = (perm: Permission | null, page: ReactElement, to?: string) => (mayOpen(perm, to) ? page : <Navigate to={home} replace />);

  const brand = (
    <div className="sidebar-brand">
      <BrandMark size={30} />
      <div className="sidebar-brand-text">
        <div className="sidebar-title">{app}</div>
        <div className="sidebar-sub">Configuration</div>
      </div>
    </div>
  );

  return (
    <div className={`options ${phone ? 'is-phone' : rail ? 'is-rail' : 'is-wide'}`}>
      {phone ? (
        <>
          <MobileBar onMenu={() => setMenuOpen(true)} />
          <Drawer open={menuOpen} onClose={() => setMenuOpen(false)} placement="left" width={290} title={null} closable={false} rootClassName="nav-drawer">
            <div className="sidebar in-drawer">
              {brand}
              <NavList compact={false} onNavigate={() => setMenuOpen(false)} />
              <div className="sidebar-foot">
                <ThemeSwitch />
                <span className="sidebar-version">v{version}</span>
              </div>
            </div>
          </Drawer>
        </>
      ) : (
        <aside className="sidebar" aria-label="Configuration sections">
          {brand}
          <NavList compact={rail} />
          <div className="sidebar-foot">
            <ThemeSwitch />
            <span className="sidebar-version">v{version}</span>
          </div>
        </aside>
      )}
      <main className="content">
        {hydrated && (
          <div className="content-inner">
            <RestoreBanner />
            <Routes>
              <Route path="/" element={<Navigate to={home} replace />} />
              <Route path="/agents" element={guard('page.agents', <AgentsPage />)} />
              <Route path="/skills" element={guard('page.skills', <SkillsPage />)} />
              <Route path="/tools" element={guard('page.tools', <ToolsPage />)} />
              <Route path="/models" element={guard('page.models', <ModelsPage />)} />
              <Route path="/voice" element={guard('page.voice', <VoicePage />)} />
              <Route path="/sites" element={guard('page.sites', <SitesPage />)} />
              <Route path="/sites/:siteId" element={guard('page.sites', <SiteDetailPage />)} />
              {/* Knowledge bases are part of Sites now (one place for a site and what the agent knows of it). */}
              <Route path="/knowledge" element={<Navigate to="/sites" replace />} />
              <Route path="/knowledge/:baseId" element={guard('page.sites', <KnowledgeBaseDetailPage />)} />
              <Route path="/general" element={guard('page.preferences', <GeneralPage />)} />
              <Route path="/appearance" element={guard('page.preferences', <AppearancePage />)} />
              <Route path="/behavior" element={guard('page.preferences', <BehaviorPage />)} />
              <Route path="/permissions" element={guard('page.preferences', <PermissionsPage />)} />
              <Route path="/privacy" element={guard('page.preferences', <PrivacyPage />)} />
              <Route path="/advanced" element={guard('page.preferences', <AdvancedPage />)} />
              <Route path="/activity" element={guard('page.activity', <ActivityPage />)} />
              <Route path="/cost" element={guard('page.cost', <CostPage />)} />
              <Route path="/account" element={<AccountPage />} />
              <Route path="/admin" element={guard('page.users', <AdminPage />, '/admin')} />
              <Route path="/overview" element={guard('audit.view', <OverviewPage />)} />
              <Route path="/audit" element={guard('audit.view', <AuditPage />)} />
              <Route path="/access" element={guard('access.manage', <AccessPage />)} />
              <Route path="/branding" element={guard('branding.edit', <BrandingPage />)} />
              <Route path="*" element={<Navigate to={home} replace />} />
            </Routes>
          </div>
        )}
      </main>
    </div>
  );
}

export function OptionsApp() {
  return (
    <HashRouter>
      <Shell />
    </HashRouter>
  );
}
