import { useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';
import { pipeline, resultLines, shown, type Tone } from './format';
import { TONE_SOFT, TONE_SOLID, TONE_TEXT, type JsonTab } from './ui';
import type { Tracked } from './job';

export function Chip({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${TONE_SOFT[tone]}`}>
      {children}
    </span>
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'quiet'; size?: 'md' | 'sm' };

const BUTTON_VARIANTS = {
  primary: 'bg-cold text-white hover:bg-cold-deep',
  secondary: 'border border-cold/40 bg-white text-cold-deep hover:border-cold hover:bg-ice',
  quiet: 'text-muted underline-offset-4 hover:text-ink hover:underline',
};

export function Button({ variant = 'primary', size = 'md', className = '', type = 'button', ...props }: ButtonProps) {
  const sizing = size === 'sm' ? 'px-2.5 py-1 text-xs' : 'px-4 py-2 text-sm';
  return (
    <button
      type={type}
      className={`inline-flex items-center gap-2 rounded-md font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${sizing} ${BUTTON_VARIANTS[variant]} ${className}`}
      {...props}
    />
  );
}

export function Field({ label, className = '', ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return (
    <label className={`block text-sm text-muted ${className}`}>
      {label}
      <input
        className="mt-1 block w-full rounded-md border border-mist bg-white px-3 py-1.5 text-ink tabular-nums shadow-xs focus:border-cold focus:outline-none focus:ring-2 focus:ring-cold/20"
        {...props}
      />
    </label>
  );
}

export function Section({
  id,
  title,
  description,
  actions,
  children,
}: {
  id: string;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-[calc(var(--header-height)+1rem)] border-t border-mist pt-8 first:border-t-0 first:pt-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
          {description && <p className="mt-1 max-w-[70ch] text-sm leading-relaxed text-muted">{description}</p>}
        </div>
        {actions}
      </div>
      <div className="mt-5">{children}</div>
    </section>
  );
}

export function Problems({ problems }: { problems: string[] }) {
  if (problems.length === 0) return null;
  return (
    <div role="alert" className="mt-4 rounded-md border border-excursion/30 bg-excursion-soft px-4 py-3 text-sm text-excursion">
      {problems.map((problem) => (
        <p key={problem}>{problem}</p>
      ))}
    </div>
  );
}

/** Sent, queued, processing, outcome: lights up step by step while the job is followed. */
function Stepper({ tracked }: { tracked: Tracked }) {
  const { labels, reached, tone, active } = pipeline(tracked);
  return (
    <ol className="grid grid-cols-4 gap-2" aria-label="Pipeline progress">
      {labels.map((label, index) => {
        const done = index < reached;
        const current = index === reached;
        const bar = done ? 'bg-cold' : current ? TONE_SOLID[tone] : 'bg-mist';
        const text = done ? 'text-cold-deep' : current ? TONE_TEXT[tone] : 'text-muted/60';
        return (
          <li key={index} aria-current={current ? 'step' : undefined}>
            <div className={`h-1.5 rounded-full ${bar} ${current && active ? 'motion-safe:animate-pulse' : ''}`} />
            <p className={`mt-1.5 text-xs font-medium ${text}`}>{label}</p>
          </li>
        );
      })}
    </ol>
  );
}

export function ResultPanel({ tracked }: { tracked: Tracked }) {
  const { result } = tracked;
  const lines = resultLines(tracked).slice(result.outcome === 'accepted' ? 2 : 1).filter((line) => line !== '');
  const status = tracked.phase?.kind === 'done' ? tracked.phase.status : undefined;
  const facts: [string, ReactNode][] = [
    ['HTTP', shown(result.status)],
    ['Round trip', `${result.durationMs} ms`],
  ];
  if (result.jobId) facts.push(['Job', <code className="break-all">{result.jobId}</code>]);
  if (status?.reading_uuid) facts.push(['Reading', <code className="break-all">{status.reading_uuid}</code>]);
  return (
    <div className="rounded-lg border border-mist bg-white p-4" aria-live="polite">
      <Stepper tracked={tracked} />
      <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        {facts.map(([term, value]) => (
          <div key={term} className="contents">
            <dt className="text-muted">{term}</dt>
            <dd className="min-w-0 tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {lines.map((line) => (
        <p key={line} className="mt-3 text-sm">
          {line}
        </p>
      ))}
    </div>
  );
}

export function JsonTabs({ tabs }: { tabs: JsonTab[] }) {
  const [active, setActive] = useState(0);
  const current = tabs[Math.min(active, tabs.length - 1)];
  if (!current) return null;
  return (
    <div className="mt-4 overflow-hidden rounded-lg border border-mist bg-white">
      <div role="tablist" className="flex gap-1 border-b border-mist bg-frost px-2 pt-2">
        {tabs.map((tab, index) => (
          <button
            key={tab.label}
            type="button"
            role="tab"
            aria-selected={tab === current}
            onClick={() => setActive(index)}
            className={`rounded-t-md px-3 py-1.5 text-xs font-medium ${
              tab === current ? 'border border-b-0 border-mist bg-white text-ink' : 'text-muted hover:text-ink'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <pre role="tabpanel" className="max-h-96 overflow-auto p-4 font-mono text-xs leading-relaxed text-ink">
        {current.text}
      </pre>
    </div>
  );
}

export function PaxafeLinks({ uuid }: { uuid: string }) {
  const base = `/readings/${encodeURIComponent(uuid)}/paxafe.json`;
  const link = 'text-cold-deep underline-offset-4 hover:underline';
  return (
    <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
      <a className={link} href={`${base}?download=1`} download>
        Download JSON
      </a>
      <a className={link} href={`${base}?doc=sensor&download=1`} download>
        Download sensor
      </a>
      <a className={link} href={`${base}?doc=location&download=1`} download>
        Download location
      </a>
    </p>
  );
}

export function Temperature({ celsius, tone }: { celsius: number | null | undefined; tone: Tone | null }) {
  if (celsius === null || celsius === undefined) return <span className="text-muted">–</span>;
  return <span className={`font-medium tabular-nums ${tone ? TONE_TEXT[tone] : ''}`}>{celsius} °C</span>;
}
