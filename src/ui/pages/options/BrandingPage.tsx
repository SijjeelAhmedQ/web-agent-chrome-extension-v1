import { App, Button, Input } from 'antd';
import { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { cleanAppName, DEFAULT_APP_NAME, MAX_APP_NAME } from '@/shared/appName';
import { saveAppName } from '@/shared/firebase/branding';
import { useAccount } from '../../hooks/useAccount';
import { useAppName } from '../../hooks/useAppName';
import { PageHeader, Section, SettingRow } from './parts';

/** The extension's name, for everyone — a Super Admin only (the security rules say so too). */
export function BrandingPage() {
  const state = useAccount();
  const app = useAppName();
  const { message } = App.useApp();
  const [name, setName] = useState(app);
  const [busy, setBusy] = useState(false);
  useEffect(() => setName(app), [app]);
  if (!state) return null;
  if (!state.superAdmin) return <Navigate to="/account" replace />;
  const next = cleanAppName(name);
  const save = (value: string) => {
    setBusy(true);
    void saveAppName(value)
      .then(() => message.success(`Everyone now sees “${cleanAppName(value)}”`))
      .catch(() => message.error('Couldn’t save it. Check that the security rules are published.'))
      .finally(() => setBusy(false));
  };
  return (
    <>
      <PageHeader title="Branding" description="The extension’s name, as every user sees it." />
      <Section>
        <SettingRow
          label="Extension name"
          htmlFor="app-name"
          description="Shown on the sign-in screen, in the side panel, in Configuration, in the browser tab and on the toolbar button’s tooltip — for every user, a few seconds after you save. (Chrome’s own extensions page keeps the name the extension was built with.)"
          stacked
        >
          <span className="branding-name">
            <Input id="app-name" value={name} maxLength={MAX_APP_NAME} onChange={(e) => setName(e.target.value)} onPressEnter={() => next && next !== app && save(next)} placeholder={DEFAULT_APP_NAME} />
            <Button type="primary" loading={busy} disabled={!next || next === app} onClick={() => save(next)}>
              Save
            </Button>
            {app !== DEFAULT_APP_NAME && (
              <Button disabled={busy} onClick={() => save(DEFAULT_APP_NAME)}>
                Back to “{DEFAULT_APP_NAME}”
              </Button>
            )}
          </span>
        </SettingRow>
      </Section>
    </>
  );
}
