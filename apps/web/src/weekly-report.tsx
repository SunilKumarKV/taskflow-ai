import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useAiJob } from './ai-job';
import { ApiError, api, orgKey, type Page, projectPath, write } from './api';
import { WeeklyReminderSettings } from './weekly-reminder';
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
type HistoryItem = Dates & { updatedAt: string; editor: { email: string } | null; version: number };
type Snapshot = HistoryItem & { text: string };
type AiDraft = { introduction: string; revision: string };

export function WeeklyReportPage() {
  const { org, orgId } = useOrg();
  const { projectId } = useParams();
  return <WeeklyReport key={orgId + '/' + projectId} orgId={orgId} projectId={projectId!} canManage={org.role !== 'MEMBER'} />;
}

function WeeklyReport({ orgId, projectId, canManage }: { orgId: string; projectId: string; canManage: boolean }) {
  const [params, setParams] = useSearchParams();
  const from = params.get('from');
  const to = params.get('to');
  const dates = from && to ? { from, to } : undefined;
  const path = projectPath(orgId, projectId) + '/weekly-report';
  const report = useQuery({
    queryKey: orgKey(orgId, 'weekly-report', projectId, dates),
    queryFn: ({ signal }) => api<Report>(path + (dates ? '?' + new URLSearchParams(dates) : ''), { signal }),
    placeholderData: (previous) => previous,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const data = report.isPlaceholderData ? undefined : report.data;
  const formDates = dates ?? report.data?.summary;

  return <>
    <Link className="back-link" to={`/org/${orgId}/projects/${projectId}`}>Back to board</Link>
    <div className="page-heading"><h1>Weekly report</h1></div>
    {formDates && <form key={dates ? dates.from + '/' + dates.to : 'default'} className="panel editor inline-form" onSubmit={(event) => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      const next = { from: String(values.get('from')), to: String(values.get('to')) };
      if (formDates.from === next.from && formDates.to === next.to && report.data) void report.refetch();
      else setParams(next);
    }}>
      <label>From<input name="from" type="date" defaultValue={formDates.from} required /></label>
      <label>Through<input name="to" type="date" defaultValue={formDates.to} required /></label>
      <button className="button primary" type="submit">Preview report</button>
    </form>}
    <ErrorNotice error={report.error} />
    {report.isError && !formDates && <button className="button" onClick={() => void report.refetch()}>Retry preview</button>}
    {report.isFetching && <Loading />}
    {data && <SnapshotEditor key={data.summary.from + '/' + data.summary.to}
      orgId={orgId} projectId={projectId} path={path} report={data} />}
    <ReportHistory orgId={orgId} projectId={projectId} path={path} />
    {canManage && <WeeklyReminderSettings orgId={orgId} projectId={projectId} path={path + '/reminder'} />}
  </>;
}

const historyKey = (orgId: string, projectId: string) => orgKey(orgId, 'weekly-report-history', projectId);
const snapshotKey = (orgId: string, projectId: string, from: string, to: string) =>
  orgKey(orgId, 'weekly-report-snapshot', projectId, from, to);
const editorName = (item: HistoryItem) => item.editor?.email ?? 'Former member';

function ReportHistory({ orgId, projectId, path }: { orgId: string; projectId: string; path: string }) {
  const [offset, setOffset] = useState(0);
  const history = useQuery({
    queryKey: [...historyKey(orgId, projectId), offset],
    queryFn: ({ signal }) => api<Page<HistoryItem>>(`${path}/history?limit=10&offset=${offset}`, { signal }),
    placeholderData: (previous) => previous,
  });
  return <section className="panel editor form-stack" aria-labelledby="report-history">
    <h2 id="report-history">Report history</h2>
    {history.isPending && <Loading />}
    <ErrorNotice error={history.error} />
    {history.data?.items.length === 0 && <p className="muted">No saved reports for this project yet.</p>}
    {!!history.data?.items.length && <div className="analytics-table-scroll" role="region" aria-label="Saved weekly reports" tabIndex={0}>
      <table className="analytics-table">
        <thead><tr><th scope="col">Date range</th><th scope="col">Last editor</th><th scope="col">Last updated</th></tr></thead>
        <tbody>{history.data.items.map((item) => <tr key={item.from + '/' + item.to}>
          <th scope="row"><Link className="text-link" to={'?' + new URLSearchParams({ from: item.from, to: item.to })}>
            {item.from} to {item.to}
          </Link></th>
          <td>{editorName(item)}</td><td><time dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleString()}</time></td>
        </tr>)}</tbody>
      </table>
    </div>}
    {(offset > 0 || (history.data?.total ?? 0) > 10) && <div className="actions">
      <button className="button" disabled={offset === 0 || history.isFetching} onClick={() => setOffset(offset - 10)}>Previous</button>
      <button className="button" disabled={offset + 10 >= (history.data?.total ?? 0) || history.isFetching}
        onClick={() => setOffset(offset + 10)}>Next</button>
    </div>}
  </section>;
}

type EditorProps = { orgId: string; projectId: string; path: string; report: Report };

function SnapshotEditor({ orgId, projectId, path, report }: EditorProps) {
  const { from, to } = report.summary;
  const url = path + '/snapshot?' + new URLSearchParams({ from, to });
  const saved = useQuery({
    queryKey: snapshotKey(orgId, projectId, from, to),
    queryFn: ({ signal }) => api<{ snapshot: Snapshot | null }>(url, { signal }),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  if (saved.isPending || saved.isFetching) return <Loading />;
  if (saved.isError) return <ErrorNotice error={saved.error} />;
  return <ReportEditor orgId={orgId} projectId={projectId} path={path} report={report} initial={saved.data.snapshot} />;
}

function ReportEditor({ orgId, projectId, path, report, initial }: EditorProps & { initial: Snapshot | null }) {
  const { from, to, timezone } = report.summary;
  const client = useQueryClient();
  const [saved, setSaved] = useState(initial);
  const [text, setText] = useState(initial?.text ?? report.heading + '\n\n' + report.sections);
  const [latest, setLatest] = useState<Snapshot>();
  const save = useMutation({
    mutationFn: () => write<Snapshot>(path + '/snapshot', { from, to, text, version: saved?.version ?? 0 }, 'PUT'),
    onSuccess: async (snapshot) => {
      setSaved(snapshot);
      setLatest(undefined);
      client.setQueryData(snapshotKey(orgId, projectId, from, to), { snapshot });
      await client.invalidateQueries({ queryKey: historyKey(orgId, projectId) });
    },
  });
  const loadLatest = useMutation({
    mutationFn: () => api<{ snapshot: Snapshot | null }>(path + '/snapshot?' + new URLSearchParams({ from, to })),
    onSuccess: ({ snapshot }) => { if (snapshot) setLatest(snapshot); },
  });
  const conflict = save.error instanceof ApiError && save.error.status === 409;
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
    {saved ? <p className="muted">Saved draft · Version {saved.version} · Last editor {editorName(saved)} ·{' '}
      <time dateTime={saved.updatedAt}>{new Date(saved.updatedAt).toLocaleString()}</time></p> :
    <p className="muted">Dates use {timezone}. Current task state as of {new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium', timeStyle: 'short', timeZone: timezone,
    }).format(new Date(report.asOf))}.</p>}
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
    <label>Report text<textarea ref={editor} rows={16} maxLength={16000} value={text} onChange={(event) => {
      setText(event.target.value);
      setCopyStatus('');
    }} /></label>
    <ErrorNotice error={save.error || loadLatest.error} />
    {conflict && <div className="form-stack">
      <div><button className="button" disabled={loadLatest.isPending} onClick={() => loadLatest.mutate()}>Review latest saved version</button></div>
      {latest && <>
        <label>Latest saved text<textarea readOnly rows={6} value={latest.text} /></label>
        <div><button className="button" onClick={() => {
          setSaved(latest);
          setLatest(undefined);
          save.reset();
          loadLatest.reset();
        }}>Keep my edits and use this version</button></div>
      </>}
    </div>}
    <div className="actions">
      <button className="button primary" disabled={!text.trim() || text.length > 16000 || text === saved?.text || save.isPending || conflict}
        onClick={() => save.mutate()}>Save draft</button>
      <button className="button" disabled={!text.trim()} onClick={() => void copy()}>Copy plain text</button>
      {save.isSuccess && text === saved?.text && <span role="status">Draft saved.</span>}
      <span role="status">{copyStatus}</span></div>
  </section>;
}
