import { Activity, BarChart3, Boxes, BookOpen, GitCompareArrows, Layers3, TrendingUp, ScanSearch, FileBarChart2, Bug, Database, ShieldAlert, BrainCircuit, Compass, Puzzle } from 'lucide-react';
import { SuiteSelector } from '../InsightScope';
import type { CSSProperties, ReactNode } from 'react';
import { overview } from '../data';
import { navigate, usePathname } from '../router';

function Link({
  href,
  children,
  className,
}: {
  href: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <a
      href={href}
      className={className}
      onClick={(event) => {
        if (
          event.button === 0 &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.shiftKey
        ) {
          event.preventDefault();
          navigate(href);
        }
      }}
    >
      {children}
    </a>
  );
}

export function AppLink({
  href,
  children,
  className,
  title,
  style,
}: {
  href: string;
  children: ReactNode;
  className?: string;
  title?: string;
  style?: CSSProperties;
}) {
  return (
    <a
      href={href}
      className={className}
      title={title}
      style={style}
      onClick={(event) => {
        if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
          event.preventDefault();
          navigate(href);
        }
      }}
    >
      {children}
    </a>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const navigation = [
    ['/overview', TrendingUp, 'Model Landscape'],
    ['/advisor', Compass, 'Model Advisor'],
    ['/compare', GitCompareArrows, 'Model Comparison'],
    ['/by-dataset', Database, 'Results by Dataset'],
    ['/errors', Bug, 'Error Analysis'],
    ['/failures', ShieldAlert, 'Failure Modes'],
    ['/skills', Puzzle, 'Skill Profile'],
    ['/budget', BrainCircuit, 'Reasoning Budget'],
    ['/reliability', Activity, 'Reliability & Efficiency'],
    ['/intelligence', ScanSearch, 'Benchmark Intelligence'],
  ] as const;
  const archive = [
    ['/models', Boxes, 'Models'],
    ['/datasets', BookOpen, 'Datasets'],
    ['/capabilities/structured-output', Layers3, 'Capabilities'],
    ['/runs', Activity, 'Runs'],
    ['/benchmarks', FileBarChart2, 'Methodology'],
  ] as const;
  const analytical = ['/', '/overview', '/landscape', '/compare', '/reliability', '/intelligence', '/errors', '/by-dataset', '/failures', '/skills', '/budget', '/advisor'].includes(pathname);
  const links = (items: typeof navigation | typeof archive) => items.map(([href,Icon,label]) => {
    const active = pathname===href || (href==='/overview'&&['/','/landscape'].includes(pathname)) ||
      (href.includes('capabilities')&&pathname.startsWith('/capabilities/')) ||
      (['/models','/datasets','/runs'].includes(href)&&pathname.startsWith(href+'/'));
    return <Link key={href} href={href} className={active?'nav-item active':'nav-item'}><Icon size={17}/><span>{label}</span></Link>;
  });
  return (
    <div className="app-shell insight-shell">
      <aside className="sidebar">
        <Link href="/overview" className="brand"><div className="brand-mark"><BarChart3 size={17}/></div><span>MCB</span></Link>
        <nav className="nav-stack" aria-label="Analyses">{links(navigation)}</nav>
        <div><div className="archive-label">Evidence</div><nav className="archive-nav" aria-label="Evidence archive">{links(archive)}</nav></div>
      </aside>
      <main className="app-content">
        {analytical&&<SuiteSelector/>}
        {overview.consolidations?.length ? (
          <div className="fixture-banner" role="status">
            Consolidated results · latest attempt per sample ·
            {overview.consolidations.some((row) => row.generation_policy.mixed_generation)
              ? ' mixed generation budgets; not a uniform-budget comparison. '
              : ' combined source runs. '}
            {[...new Set(overview.consolidations.map((row) => row.run_id))].map((runId) => (
              <Link key={runId} href={`/runs/${encodeURIComponent(runId)}`}>{runId} </Link>
            ))}
          </div>
        ) : null}
        {children}
      </main>
    </div>
  );
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="page-header premium">
      <div>
        {eyebrow ? <div className="eyebrow">{eyebrow}</div> : null}
        <h1>{title}</h1>
        {description ? <p>{description}</p> : null}
      </div>
      {actions ? <div className="header-actions">{actions}</div> : null}
    </header>
  );
}
