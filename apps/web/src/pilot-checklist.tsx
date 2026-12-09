import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Circle } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api, orgKey, orgPath } from './api';
import { useOrg } from './organization-context';
import { ErrorNotice, Loading } from './ui';

type Progress = {
  projectId: string | null;
  hasTask: boolean;
  hasTeammateInvitation: boolean;
};

export function PilotChecklist() {
  const { org, orgId } = useOrg();
  const base = `/org/${orgId}`;
  const canManage = org.role !== 'MEMBER';
  const progress = useQuery({
    queryKey: orgKey(orgId, 'onboarding'),
    queryFn: ({ signal }) => api<Progress>(orgPath(orgId) + '/onboarding', { signal }),
  });
  const data = progress.data;
  const steps = data && [
    {
      title: 'Create a project', done: Boolean(data.projectId),
      to: canManage ? base + '/projects?new=1' : undefined, action: 'Create project',
      help: 'An organization owner or admin can create a project.',
    },
    {
      title: 'Create or approve a task', done: data.hasTask,
      to: data.projectId ? `${base}/projects/${data.projectId}` : undefined, action: 'Open project',
      help: 'Create a project first.',
    },
    {
      title: 'Invite a teammate', done: data.hasTeammateInvitation,
      to: canManage ? base + '/invitations' : undefined, action: 'Send an invitation',
      help: 'An organization owner or admin can invite teammates.',
    },
  ];
  return <section className="panel dashboard-section" aria-labelledby="first-run-heading">
    <div className="section-heading"><h2 id="first-run-heading">Get started</h2>
      {steps && <span className="muted">{steps.filter(({ done }) => done).length} of {steps.length} complete</span>}
    </div>
    {progress.isPending && <Loading />}
    <ErrorNotice error={progress.error} />
    {progress.isError && <button className="button" onClick={() => void progress.refetch()}>Retry progress</button>}
    {steps && <ol className="pilot-steps">
      {steps.map(({ title, done, to, action, help }) => <li key={title}>
        {done ? <CheckCircle2 aria-hidden="true" size={18} /> : <Circle aria-hidden="true" size={18} />}
        <div><strong>{title}</strong><span className="muted">{done ? 'Complete' : to ? 'To do' : help}</span></div>
        {!done && to && <Link className="button" to={to}>{action}</Link>}
      </li>)}
    </ol>}
  </section>;
}
