import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppConfig } from '../../src/api-types';
import { api, message } from './api';
import { ApiStatus } from './ApiStatus';
import { PipelinePanel } from './Pipeline';
import { QuarantinePanel, ReadingsPanel } from './Inspect';
import { Button } from './parts';
import { BurstPanel, SamplesPanel, TripPanel } from './RunPanels';
import { SendPanel } from './SendPanel';

const SECTIONS = [
  { id: 'pipeline', label: 'Pipeline health' },
  { id: 'send', label: 'Send one reading' },
  { id: 'samples', label: 'All samples' },
  { id: 'trip', label: 'Trip' },
  { id: 'burst', label: 'Burst' },
  { id: 'quarantine', label: 'Quarantine' },
  { id: 'readings', label: 'Stored readings' },
];

export function App() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Bumped after anything that may have stored or quarantined a reading, so both lists load again.
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = useCallback(() => setRefreshKey((key) => key + 1), []);
  // Bumped only by the Refresh button, so the status chip checks again if it had given up.
  const [recheckKey, setRecheckKey] = useState(0);

  useEffect(() => {
    api.config().then(setConfig, (err: unknown) => setError(message(err)));
  }, []);

  // The sticky header's height changes as it wraps, so the section nav and anchor jumps read it from a variable.
  const header = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = header.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      document.documentElement.style.setProperty('--header-height', `${element.offsetHeight}px`);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [config]);

  if (error) return <p className="p-8 text-sm text-excursion">Couldn't load the sender: {error}. Reload to try again.</p>;
  if (!config) return <p className="p-8 text-sm text-muted">Loading…</p>;

  const links = [
    { label: 'API docs', href: config.docsUrl },
    ...(config.queueDashboardUrl ? [{ label: 'Queue dashboard', href: config.queueDashboardUrl }] : []),
    ...config.readmeLinks,
  ];
  return (
    <div className="min-h-screen">
      <header ref={header} className="sticky top-0 z-20 border-b border-mist bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-end justify-between gap-x-6 gap-y-2 px-6 py-3">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">Mock Tive sender</h1>
            <p className="mt-1 text-sm text-muted">
              Sends Tive webhook payloads to <code className="text-ink">{config.target}</code> and follows each one into
              the stored PAXAFE documents.
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <ApiStatus onReady={refresh} recheckKey={recheckKey} />
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  refresh();
                  setRecheckKey((key) => key + 1);
                }}
              >
                Refresh
              </Button>
            </div>
          </div>
          <nav className="flex flex-wrap gap-x-5 gap-y-1 text-sm" aria-label="Documentation">
            {links.map(({ label, href }) => (
              <a key={label} href={href} target="_blank" rel="noopener noreferrer" className="text-cold-deep underline-offset-4 hover:underline">
                {label}
              </a>
            ))}
          </nav>
        </div>
      </header>
      <div className="mx-auto max-w-6xl px-6 pb-16 lg:grid lg:grid-cols-[170px_minmax(0,1fr)] lg:gap-10">
        <nav className="sticky top-(--header-height) hidden self-start pt-8 lg:block" aria-label="Sections">
          <ul className="space-y-1 border-l border-mist text-sm">
            {SECTIONS.map(({ id, label }) => (
              <li key={id}>
                <a href={`#${id}`} className="-ml-px block border-l border-transparent py-1 pl-3 text-muted hover:border-cold hover:text-ink">
                  {label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <main className="min-w-0 space-y-10 pt-2">
          <PipelinePanel refreshKey={refreshKey} />
          <SendPanel config={config} onStored={refresh} />
          <SamplesPanel config={config} onChanged={refresh} />
          <TripPanel config={config} onChanged={refresh} />
          <BurstPanel config={config} onChanged={refresh} />
          <QuarantinePanel refreshKey={refreshKey} onChanged={refresh} />
          <ReadingsPanel refreshKey={refreshKey} />
        </main>
      </div>
    </div>
  );
}
