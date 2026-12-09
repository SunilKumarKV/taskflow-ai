import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAiJob } from './ai-job';
import { api, orgKey, projectPath, write } from './api';
import { useOrg } from './organization-context';
import { ErrorNotice, Loading } from './ui';

type Dates = { from: string; to: string };
type Report = {
  summary: Dates & { timezone: string };
  heading: string;
  sections: string;
  asOf: string;
  revision: string;
};
type AiDraft = { introduction: string; revision: string };

export function WeeklyReportPage() {
  const { orgId } = useOrg();
  const { projectId } = useParams();
  return <WeeklyReport key={orgId + '/' + projectId} orgId={orgId} projectId={projectId!} />;
}

function WeeklyReport({ orgId, projectId }: { orgId: string; projectId: string }) {
  const [dates, setDates] = useState<Dates>();
  const path = projectPath(orgId, projectId) + '/weekly-report';
  const report = useQuery({
    queryKey: orgKey(orgId, 'weekly-report', projectId, dates),
    queryFn: ({ signal }) => api<Report>(path + (dates ? '?' + new URLSearchParams(dates) : ''), { signal }),
    placeholderData: (previous) => previous,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const data = report.isPlaceholderData ? undefined : report.data;
  const formDates = report.data?.summary ?? dates;

  return <>
    <Link className="back-link" to={`/org/${orgId}/projects/${projectId}`}>Back to board</Link>
    <div className="page-heading"><h1>Weekly report</h1></div>
    {formDates && <form className="panel editor inline-form" onSubmit={(event) => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      const next = { from: String(values.get('from')), to: String(values.get('to')) };
      if (dates?.from === next.from && dates.to === next.to) void report.refetch();
      else setDates(next);
    }}>
      <label>From<input name="from" type="date" defaultValue={formDates.from} required /></label>
      <label>Through<input name="to" type="date" defaultValue={formDates.to} required /></label>
      <button className="button primary" type="submit">Preview report</button>
    </form>}
    <ErrorNotice error={report.error} />
    {report.isError && !formDates && <button className="button" onClick={() => void report.refetch()}>Retry preview</button>}
    {report.isFetching && <Loading />}
    {data && <ReportEditor key={data.revision} orgId={orgId} projectId={projectId} path={path} report={data} />}
  </>;
}

function ReportEditor({ orgId, projectId, path, report }: {
  orgId: string; projectId: string; path: string; report: Report;
}) {
  const { from, to, timezone } = report.summary;
  const [text, setText] = useState(report.heading + '\n\n' + report.sections);
  const [copyStatus, setCopyStatus] = useState('');
  const editor = useRef<HTMLTextAreaElement>(null);
  const ai = useAiJob<AiDraft, Dates>(orgId, projectId,
    (dates) => write<{ state: 'queued'; jobId: string }>(path + '/draft', dates));
  const introduction = ai.result?.revision === report.revision ? ai.result.introduction : undefined;

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus('Report copied.');
    } catch {
      editor.current?.focus();
      editor.current?.select();
      setCopyStatus('Copy is unavailable here. Use your keyboard to copy the selected report.');
    }
  }

  return <section className="panel editor form-stack" aria-labelledby="report-preview">
    <h2 id="report-preview">Report preview</h2>
    <p className="muted">Dates use {timezone}. Current task state as of {new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium', timeStyle: 'short', timeZone: timezone,
    }).format(new Date(report.asOf))}.</p>
    <div className="actions">
      <button className="button" disabled={ai.busy} onClick={() => ai.submit({ from, to })}>Draft an introduction with AI</button>
      {ai.busy && <span role="status">Drafting introduction…</span>}
    </div>
    {ai.error && <p className="notice error" role="alert">AI drafting is unavailable. You can edit and copy the report below.</p>}
    {ai.result && !introduction && <p className="muted">The report changed during drafting. Preview it again before using AI.</p>}
    {introduction && <div>
      <p>{introduction}</p>
      <button className="button" disabled={text.includes(introduction)} onClick={() => {
        const heading = report.heading + '\n\n';
        setText(text.startsWith(heading) ? heading + introduction + '\n\n' + text.slice(heading.length) : introduction + '\n\n' + text);
      }}>Add introduction</button>
    </div>}
    <label>Report text<textarea ref={editor} rows={16} value={text} onChange={(event) => {
      setText(event.target.value);
      setCopyStatus('');
    }} /></label>
    <div className="actions"><button className="button primary" disabled={!text.trim()} onClick={() => void copy()}>Copy plain text</button>
      <span role="status">{copyStatus}</span></div>
  </section>;
}
