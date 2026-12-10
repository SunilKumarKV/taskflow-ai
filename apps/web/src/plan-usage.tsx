import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, orgKey, orgPath, write } from './api';
import { InvitationSettings } from './organization';
import { useOrg } from './organization-context';
import { Empty, ErrorNotice, Loading } from './ui';

type Usage = { used: number; limit: number };
type PlanUsageReport = {
  plan: 'FREE' | 'PRO';
  projects: Usage;
  activeMembers: Usage;
  aiRequests: Usage & { resetsAt: string };
};

const planNames = { FREE: 'Free', PRO: 'Pro' };
const utcTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });

function usageStatus({ used, limit }: Usage, message: string) {
  if (used < limit) return 'Available';
  return <><strong>{used > limit ? 'Over limit' : 'Limit reached'}</strong><br />{message}</>;
}

export function PlanUsagePage() {
  const { org, orgId } = useOrg();
  const manager = org.role === 'OWNER' || org.role === 'ADMIN';
  const usage = useQuery({
    queryKey: orgKey(orgId, 'plan-usage'),
    queryFn: ({ signal }) => api<PlanUsageReport>(orgPath(orgId) + '/plan-usage', { signal }),
    enabled: manager,
  });

  return <>
    <div className="page-heading"><div><h1>Organization settings</h1><p>{org.organization.name}</p></div></div>
    {!manager ? <Empty title="Plan & Usage is available to organization owners and admins." /> : <section className="panel editor form-stack">
      <div className="section-heading"><h2>Plan &amp; Usage</h2>
        {usage.data && !usage.isError && <strong>{planNames[usage.data.plan]} plan</strong>}
      </div>
      {usage.isPending && <Loading />}
      <ErrorNotice error={usage.error} />
      {usage.isError && <div><button className="button" onClick={() => void usage.refetch()}>Retry</button></div>}
      {usage.data && !usage.isError && <div className="analytics-table-scroll" role="region" aria-label="Plan usage table" tabIndex={0}>
        <table className="analytics-table">
          <caption>Current usage and limits for this organization.</caption>
          <thead><tr><th scope="col">Resource</th><th scope="col">Used</th><th scope="col">Limit</th><th scope="col">Status</th></tr></thead>
          <tbody>
            <tr><th scope="row">Projects</th><td>{usage.data.projects.used}</td><td>{usage.data.projects.limit}</td>
              <td>{usageStatus(usage.data.projects, 'Remove a project to free a slot.')}</td></tr>
            <tr><th scope="row">Active members</th><td>{usage.data.activeMembers.used}</td><td>{usage.data.activeMembers.limit}</td>
              <td>{usageStatus(usage.data.activeMembers, 'Free a seat before accepting another invitation.')}</td></tr>
            <tr><th scope="row">AI requests today</th><td>{usage.data.aiRequests.used}</td><td>{usage.data.aiRequests.limit}</td>
              <td>{usageStatus(usage.data.aiRequests, 'Try again after the daily reset.')}</td></tr>
          </tbody>
        </table>
        <p className="muted">AI usage resets at <time dateTime={usage.data.aiRequests.resetsAt}>
          {utcTime.format(new Date(usage.data.aiRequests.resetsAt))} UTC</time>.</p>
      </div>}
    </section>}
    {manager && <ReportTimezone key={orgId} orgId={orgId} timezone={org.organization.timezone} />}
    {manager && <InvitationSettings />}
  </>;
}

function ReportTimezone({ orgId, timezone }: { orgId: string; timezone: string }) {
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: (timezone: string) => write<{ timezone: string }>(orgPath(orgId) + '/timezone', { timezone }, 'PATCH'),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: orgKey(orgId, 'summary') }),
        client.invalidateQueries({ queryKey: orgKey(orgId, 'weekly-report') }),
        client.invalidateQueries({ queryKey: orgKey(orgId, 'weekly-reminder') }),
      ]);
    },
  });
  return <form className="panel editor form-stack" onSubmit={(event) => {
    event.preventDefault();
    save.mutate(String(new FormData(event.currentTarget).get('timezone')));
  }}>
    <h2>Weekly report timezone</h2>
    <label>IANA timezone<input name="timezone" defaultValue={timezone} required maxLength={80} placeholder="Asia/Kolkata" /></label>
    <ErrorNotice error={save.error} />
    <div className="actions"><button className="button" disabled={save.isPending}>Save timezone</button>
      {save.isSuccess && <span role="status">Timezone saved.</span>}</div>
  </form>;
}
