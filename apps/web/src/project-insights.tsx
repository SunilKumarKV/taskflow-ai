import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Sparkles } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { api, orgKey, type Priority, projectPath, type Status, statusNames } from './api';
import { useAiJob } from './ai-job';
import { useOrg } from './organization-context';
import { Empty, ErrorNotice, Loading } from './ui';

type Facts = {
  revision: string;
  asOf: string;
  contextTaskCount: number;
  metrics: {
    total: number;
    statusCounts: Record<Status, number>;
    completionPercent: number;
    overdueCount: number;
    overdue: { taskId: string; title: string; deadline: string }[];
  };
};
type InsightReport = Facts & {
  report: {
    summary: string;
    progress: string;
    suggestedPriorities: { taskId: string; priority: Priority; reason: string }[];
    potentialDelays: { taskId: string; reason: string }[];
  } | null;
  taskReferences: { id: string; title: string; priority: Priority }[];
};

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const statuses: Status[] = ['TODO', 'IN_PROGRESS', 'DONE'];

export function ProjectInsightsPage() {
  const { orgId } = useOrg();
  const { projectId } = useParams();
  if (!projectId) return null;
  return <ProjectInsights key={orgId + '/' + projectId} orgId={orgId} projectId={projectId} />;
}

function ProjectInsights({ orgId, projectId }: { orgId: string; projectId: string }) {
  const client = useQueryClient();
  const queryKey = orgKey(orgId, 'ai-insight-facts', projectId);
  const url = projectPath(orgId, projectId) + '/ai/insights';
  const boardRoute = `/org/${orgId}/projects/${projectId}`;
  const facts = useQuery({
    queryKey,
    queryFn: ({ signal }) => api<Facts>(url, { signal }),
    refetchInterval: 30_000,
  });
  const generate = useAiJob<InsightReport, void>(
    orgId, projectId, () => api(url, { method: 'POST' }),
    () => client.invalidateQueries({ queryKey }),
  );
  const metrics = facts.data?.metrics;
  const generated = generate.result;
  const report = generated?.report;
  const stale = Boolean(generated && facts.data && generated.revision !== facts.data.revision);
  const references = new Map(generated?.taskReferences.map((task) => [task.id, task]));
  const taskLink = (id: string, title: string) =>
    <Link className="text-link" to={boardRoute + '/tasks/' + id}>{title}</Link>;

  return <>
    <Link className="back-link" to={boardRoute}><ArrowLeft size={16} /> Back to board</Link>
    <div className="page-heading">
      <div><h1>Project insights</h1><p>Review AI suggestions alongside the current project data.</p></div>
      <button className="button primary" disabled={!metrics?.total || facts.isError || generate.busy}
        onClick={() => generate.submit()}><Sparkles size={17} /> {report ? 'Regenerate report' : 'Generate report'}</button>
    </div>
    <ErrorNotice error={facts.error || generate.error} />
    {facts.isPending && <Loading />}
    {!generate.error && generate.busy && <p className="muted" role="status">
      {generate.state === 'running' ? 'Generating a report…' : 'Report queued…'}
    </p>}
    {metrics && !facts.isError && <>
      <section className="panel editor form-stack" aria-label="Current project metrics">
        <div className="section-heading"><h2>Current progress</h2><strong>{metrics.completionPercent}% complete</strong></div>
        <div className="metrics">{statuses.map((status) => <div className="metric panel" key={status}>
          <span>{statusNames[status]}</span><strong>{metrics.statusCounts[status]}</strong>
        </div>)}</div>
        <p><strong>{metrics.total}</strong> total tasks · <strong>{metrics.overdueCount}</strong> overdue</p>
        {!!metrics.overdue.length && <ul aria-label="Overdue tasks">
          {metrics.overdue.map(({ taskId, title, deadline }) => <li className="dashboard-row" key={taskId}>
            {taskLink(taskId, title)}<time className="muted" dateTime={deadline}>{dateTime.format(new Date(deadline))}</time>
          </li>)}
        </ul>}
        {metrics.overdueCount > metrics.overdue.length && <p className="muted">Showing the first {metrics.overdue.length} overdue tasks.</p>}
      </section>
      {metrics.total === 0 && <Empty title="No tasks yet"><p>Add tasks to the project before generating a report.</p></Empty>}
      {generated && report && <>
        {stale && <p className="notice error" role="status">Project data changed since this report was generated. Regenerate it for current suggestions.</p>}
        <section className="panel editor form-stack" aria-label="AI project report">
          <p className="muted" role="status">Report ready for review.</p>
          <div className="section-heading"><h2>AI project report</h2>
            <time className="muted" dateTime={generated.asOf}>{dateTime.format(new Date(generated.asOf))}</time></div>
          {generated.contextTaskCount < generated.metrics.total &&
            <p className="muted">The report considered {generated.contextTaskCount} of {generated.metrics.total} tasks.</p>}
          <h3>Summary</h3><p className="comment-body">{report.summary}</p>
          <h3>Progress report</h3><p className="comment-body">{report.progress}</p>
          <h3>Suggested priorities</h3>
          {report.suggestedPriorities.length === 0 && <p className="muted">No priority changes suggested.</p>}
          <ul>{report.suggestedPriorities.map(({ taskId, priority, reason }) => <li className="collaboration-row" key={taskId}>
            <header>{taskLink(taskId, references.get(taskId)?.title ?? taskId)}
              <strong>{references.get(taskId)?.priority} → {priority}</strong></header>
            <p className="comment-body">{reason}</p>
          </li>)}</ul>
          <h3>Potential delays</h3>
          {report.potentialDelays.length === 0 && <p className="muted">No potential delays flagged.</p>}
          <ul>{report.potentialDelays.map(({ taskId, reason }) => <li className="collaboration-row" key={taskId}>
            {taskLink(taskId, references.get(taskId)?.title ?? taskId)}<p className="comment-body">{reason}</p>
          </li>)}</ul>
        </section>
      </>}
    </>}
  </>;
}
