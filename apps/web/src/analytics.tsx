import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type Named, orgKey, orgPath, type Status } from './api';
import { useOrg } from './organization-context';
import { Empty, ErrorNotice, Loading } from './ui';

type ProjectMetrics = Named & {
  total: number; status: Record<Status, number>; progressPercent: number | null;
  completedInRange: number; overdueInRange: number;
};
type AnalyticsReport = {
  range: { from: string; to: string; timezone: 'UTC' };
  asOf: string;
  projectOptions: Named[];
  projects: ProjectMetrics[];
  summary: { completedInRange: number; overdueInRange: number; open: number; unassignedOpen: number };
  assignees: { userId: string; email: string; open: number }[];
};
type Filters = { from: string; to: string; projectId: string };

function defaultFilters(): Filters {
  const today = new Date();
  return {
    from: new Date(today.getTime() - 29 * 86_400_000).toISOString().slice(0, 10),
    to: today.toISOString().slice(0, 10),
    projectId: '',
  };
}

export function AnalyticsPage() {
  const { orgId } = useOrg();
  return <Analytics key={orgId} orgId={orgId} />;
}

function Analytics({ orgId }: { orgId: string }) {
  const [filters, setFilters] = useState(defaultFilters);
  const [applied, setApplied] = useState(filters);
  const params = new URLSearchParams({ from: applied.from, to: applied.to });
  if (applied.projectId) params.set('projectId', applied.projectId);
  const report = useQuery({
    queryKey: orgKey(orgId, 'analytics', applied),
    queryFn: ({ signal }) => api<AnalyticsReport>(orgPath(orgId) + '/analytics?' + params, { signal }),
    placeholderData: (previous) => previous,
  });
  const data = report.data;
  const rangeInverted = Boolean(filters.from && filters.to && filters.from > filters.to);

  return <>
    <div className="page-heading"><div><h1>Analytics</h1><p>Project progress, workload, and completed tasks.</p></div></div>
    <form className="panel editor form-stack" onSubmit={(event) => {
      event.preventDefault();
      if (!rangeInverted) setApplied({ ...filters });
    }}>
      <div className="inline-form analytics-filters">
        <label>Project<select aria-label="Project" value={filters.projectId} onChange={({ target }) => setFilters({ ...filters, projectId: target.value })}>
          <option value="">All projects</option>
          {data?.projectOptions.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select></label>
        <label>From (UTC)<input type="date" required value={filters.from}
          onChange={({ target }) => setFilters({ ...filters, from: target.value })} /></label>
        <label>To (UTC)<input type="date" required value={filters.to}
          onChange={({ target }) => setFilters({ ...filters, to: target.value })} /></label>
        <button className="button primary" disabled={rangeInverted}>Apply filters</button>
      </div>
      {rangeInverted && <p className="notice error" role="alert">The end date must be on or after the start date.</p>}
      <p className="muted">Both dates are inclusive in UTC. The range filters completed tasks and overdue deadlines. Workload and progress show current status.</p>
    </form>
    <ErrorNotice error={report.error} />
    {report.isError && <div><button className="button" onClick={() => void report.refetch()}>Retry</button></div>}
    {report.isFetching && <Loading />}
    {data && !report.isPlaceholderData && !report.isError && <>
      <section className="metrics" aria-label="Analytics totals">
        <div className="metric panel"><span>Completed in range</span><strong>{data.summary.completedInRange}</strong></div>
        <div className="metric panel"><span>Overdue in range</span><strong>{data.summary.overdueInRange}</strong></div>
        <div className="metric panel"><span>Open now</span><strong>{data.summary.open}</strong></div>
      </section>
      {!data.projects.length ? <Empty title="No projects yet" /> : <section className="panel editor form-stack">
        <h2>Project progress</h2>
        <div className="analytics-table-scroll" role="region" aria-label="Project progress table" tabIndex={0}>
          <table className="analytics-table">
            <caption>Completion and overdue deadlines from {data.range.from} through {data.range.to} ({data.range.timezone}).</caption>
            <thead><tr><th scope="col">Project</th><th scope="col">To do</th><th scope="col">In progress</th><th scope="col">Done now</th>
              <th scope="col">Progress</th><th scope="col">Completed in range</th><th scope="col">Overdue in range</th></tr></thead>
            <tbody>{data.projects.map((project) => <tr key={project.id}>
              <th scope="row"><Link className="text-link" to={`/org/${orgId}/projects/${project.id}`}>{project.name}</Link></th>
              <td>{project.status.TODO}</td><td>{project.status.IN_PROGRESS}</td><td>{project.status.DONE}</td>
              <td>{project.progressPercent === null ? 'No tasks' : `${project.progressPercent}%`}</td>
              <td>{project.completedInRange}</td><td>{project.overdueInRange}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </section>}
      <section className="panel editor form-stack">
        <h2>Open tasks by assignee</h2>
        {data.summary.open === 0 ? <Empty title="No open tasks" /> :
          <div className="analytics-table-scroll" role="region" aria-label="Workload table" tabIndex={0}>
            <table className="analytics-table">
              <caption>Current workload. A task assigned to multiple people counts once for each assignee.</caption>
              <thead><tr><th scope="col">Assignee</th><th scope="col">Open tasks</th></tr></thead>
              <tbody>
                {data.assignees.map(({ userId, email, open }) => <tr key={userId}><th scope="row">{email}</th><td>{open}</td></tr>)}
                <tr><th scope="row">Unassigned</th><td>{data.summary.unassignedOpen}</td></tr>
              </tbody>
            </table>
          </div>}
      </section>
    </>}
  </>;
}
