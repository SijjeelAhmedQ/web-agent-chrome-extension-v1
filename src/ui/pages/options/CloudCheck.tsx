import { Button } from 'antd';
import { CheckCircle2, CloudOff, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { checkCloud, type CloudCheck } from '@/shared/firebase/sync';
import { Section, SettingRow } from './parts';

/** “2 min ago”, “just now”. */
function ago(at: number | undefined, now = Date.now()): string {
  if (!at) return 'not yet';
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : new Date(at).toLocaleString();
}

/** The account's cloud copy next to this browser's: every knowledge entry, the history, the setup — counted. */
export function CloudCheckSection({ uid }: { uid: string }) {
  const [result, setResult] = useState<CloudCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = () => {
    setBusy(true);
    setError('');
    void checkCloud(uid)
      .then(setResult)
      .catch(() => setError('Couldn’t read the cloud copy. Check the connection and try again.'))
      .finally(() => setBusy(false));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once per user
  useEffect(run, [uid]);
  const allThere = !!result && result.configSaved && result.configMatches && result.bases.every((b) => !b.missing.length) && result.tasks.cloud >= result.tasks.here;
  return (
    <Section
      title="In the cloud"
      description="What your account holds in Firebase, next to what this browser has."
      actions={
        <Button icon={<RefreshCw size={15} className={busy ? 'spin' : undefined} />} onClick={run} disabled={busy}>
          Check now
        </Button>
      }
    >
      {error && (
        <p className="auth-error" role="alert">
          {error}
        </p>
      )}
      {!result && !error && <p className="cloud-count">Reading the cloud copy…</p>}
      {result && (
        <>
          <p className={`cloud-verdict ${allThere ? 'ok' : 'warn'}`} role="status">
            {allThere ? <CheckCircle2 size={16} aria-hidden /> : <CloudOff size={16} aria-hidden />}
            {allThere ? 'Everything in this browser is in the cloud.' : 'Not all of it is in the cloud yet — it syncs in a few seconds; check again.'}
          </p>
          {result.bases.map((b) => (
            <SettingRow
              key={b.name}
              label={`Knowledge: ${b.name}`}
              description={b.missing.length ? `Not in the cloud yet: ${b.missing.slice(0, 5).join(', ')}${b.missing.length > 5 ? ` and ${b.missing.length - 5} more` : ''}` : 'Every entry is there.'}
            >
              <span className="cloud-count">
                <strong>{b.cloud}</strong> in the cloud · {b.here} here
              </span>
            </SettingRow>
          ))}
          <SettingRow label="History (chat)" description="Kept without the people in it — names, dates of birth, e-mails, phones, NHIs and addresses are taken out.">
            <span className="cloud-count">
              <strong>{result.tasks.cloud}</strong> in the cloud · {result.tasks.here} here
            </span>
          </SettingRow>
          <SettingRow label="Agents, skills, tools, sites, settings" description="Without the API keys.">
            <span className="cloud-count">{!result.configSaved ? 'Not saved yet' : result.configMatches ? 'Saved — the same as here' : 'Saved — the latest change is on its way'}</span>
          </SettingRow>
          <SettingRow label="Last synced">
            <span className="cloud-count">{ago(result.lastSync)}</span>
          </SettingRow>
        </>
      )}
    </Section>
  );
}
