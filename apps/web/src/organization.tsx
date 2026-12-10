import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownRight, ArrowLeft, ArrowRight, Building2, FolderKanban, Layers3, Mail, Plus, Search } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, type Invitation, type Named, type Page, type Project, type Workspace, orgKey, orgPath, write } from './api';
import { PilotChecklist } from './pilot-checklist';
import { useOrg } from './organization-context';
import { readableDate } from './api';
import { Empty, ErrorNotice, Loading } from './ui';

function projectQuery(orgId: string, search = '', offset = 0) {
  const query = new URLSearchParams({ limit: '12', offset: String(offset) });
  if (search) query.set('q', search);
  return {
    queryKey: orgKey(orgId, 'projects', search, offset),
    queryFn: ({ signal }: { signal: AbortSignal }) => api<Page<Project>>(`${orgPath(orgId)}/projects?${query}`, { signal }),
  };
}

export function Dashboard() {
  const { org, orgId } = useOrg();
  const projects = useQuery(projectQuery(orgId));
  const base = `/org/${orgId}`;
  return <>
    <div className="page-heading"><div><h1>Dashboard</h1><p>Overview of {org.organization.name}.</p></div>
      <Link className="button primary" to={base + '/projects'}>View projects <ArrowRight size={16} /></Link></div>
    <PilotChecklist />
    <div className="metrics">
      <div className="panel metric"><span><FolderKanban size={18} /> Projects</span><strong>{projects.data?.total ?? '—'}</strong></div>
      <div className="panel metric"><span><Layers3 size={18} /> Workspaces</span><strong>{org.workspaces.length}</strong></div>
      <div className="panel metric"><span><Building2 size={18} /> Your role</span><strong className="role-value">{org.role.toLowerCase()}</strong></div>
    </div>
    <section className="panel dashboard-section"><div className="section-heading"><h2>Recent projects</h2><Link className="text-link" to={base + '/projects'}>All projects <ArrowRight size={15} /></Link></div>
      <ErrorNotice error={projects.error} />{projects.isPending && <Loading />}
      {projects.data?.items.length === 0 && <Empty title="No projects yet"><Link className="button" to={base + '/projects'}>Go to projects</Link></Empty>}
      {projects.data?.items.slice(0, 4).map((project) => <Link className="dashboard-row" key={project.id} to={`${base}/projects/${project.id}`}>
        <span className="tile-icon"><FolderKanban size={18} /></span><strong>{project.name}</strong><span className="muted">{readableDate(project.updatedAt)}</span><ArrowDownRight size={16} />
      </Link>)}
    </section>
    <WorkspaceDirectory key={orgId} />
  </>;
}

function WorkspaceDirectory() {
  const { org, orgId } = useOrg();
  const client = useQueryClient();
  const [creating, setCreating] = useState(false);
  const mutation = useMutation({
    mutationFn: (name: string) => write<Named>(orgPath(orgId) + '/workspaces', { name }),
    onSuccess: async () => { setCreating(false); await client.invalidateQueries({ queryKey: orgKey(orgId, 'summary') }); },
  });
  return <section className="panel dashboard-section">
    <div className="section-heading"><h2>Workspaces</h2>{org.role !== 'MEMBER' &&
      <button className="button" onClick={() => setCreating(!creating)}><Plus size={16} /> New workspace</button>}</div>
    {creating && <form className="inline-form" onSubmit={(event) => {
      event.preventDefault();
      mutation.mutate(String(new FormData(event.currentTarget).get('name')).trim());
    }}><label>Workspace name<input name="name" required maxLength={100} /></label><button className="button primary" disabled={mutation.isPending}>Create workspace</button></form>}
    <ErrorNotice error={mutation.error} />
    {org.workspaces.length === 0 && <Empty title="No workspaces yet" />}
    {org.workspaces.map((workspace) => <Link className="dashboard-row" key={workspace.id} to={`/org/${orgId}/workspaces/${workspace.id}`}>
      <span className="tile-icon"><Layers3 size={18} /></span><strong>{workspace.name}</strong><ArrowRight size={16} />
    </Link>)}
  </section>;
}

export function WorkspacePage() {
  const { orgId } = useOrg();
  const { workspaceId } = useParams();
  const workspace = useQuery({
    queryKey: orgKey(orgId, 'workspace', workspaceId),
    queryFn: ({ signal }) => api<Workspace>(`${orgPath(orgId)}/workspaces/${workspaceId}`, { signal }),
  });
  return <>
    <Link className="back-link" to={`/org/${orgId}`}><ArrowLeft size={16} /> Dashboard</Link>
    <ErrorNotice error={workspace.error} />{workspace.isPending && <Loading />}
    {workspace.data && <>
      <div className="page-heading"><div><h1>{workspace.data.name}</h1><p>Workspace teams</p></div></div>
      <PilotChecklist />
      <div className="panel dashboard-section">{workspace.data.teams.map((team) =>
        <div className="dashboard-row" key={team.id}><Layers3 size={18} /><strong>{team.name}</strong></div>)}
        {workspace.data.teams.length === 0 && <Empty title="No teams in this workspace yet" />}
      </div>
    </>}
  </>;
}

export function Projects() {
  const { orgId } = useOrg();
  return <ProjectDirectory key={orgId} />;
}

function ProjectDirectory() {
  const { org, orgId } = useOrg();
  const navigate = useNavigate();
  const client = useQueryClient();
  const [params] = useSearchParams();
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [creating, setCreating] = useState(() => params.get('new') === '1' && org.role !== 'MEMBER');
  const projects = useQuery(projectQuery(orgId, search.trim(), offset));
  const mutation = useMutation({
    mutationFn: (data: object) => write<Project>(orgPath(orgId) + '/projects', data),
    onSuccess: (project) => {
      void client.invalidateQueries({ queryKey: orgKey(orgId, 'projects') });
      void client.invalidateQueries({ queryKey: orgKey(orgId, 'onboarding') });
      navigate(`/org/${orgId}/projects/${project.id}`);
    },
  });
  return <>
    <div className="page-heading"><div><h1>Projects</h1><p>Projects in {org.organization.name}.</p></div>{org.role !== 'MEMBER' &&
      <button className="button primary" onClick={() => setCreating(!creating)}><Plus size={18} /> New project</button>}</div>
    {creating && <form className="form-stack panel editor" onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      mutation.mutate({ name: String(fields.get('name')).trim(), description: String(fields.get('description')).trim() || null });
    }}>
      <h2>Create project</h2>
      <label>Project name<input autoFocus name="name" maxLength={100} required /></label>
      <label>Description<textarea name="description" maxLength={5000} rows={3} /></label>
      <ErrorNotice error={mutation.error} /><div className="actions"><button className="button primary" disabled={mutation.isPending}>Create project</button>
        <button type="button" className="button" onClick={() => setCreating(false)}>Cancel</button></div>
    </form>}
    <label className="search"><Search size={17} /><input aria-label="Search projects" placeholder="Search projects…" value={search}
      maxLength={100} onChange={({ target }) => { setSearch(target.value); setOffset(0); }} /></label>
    <ErrorNotice error={projects.error} />{projects.isPending && <Loading />}
    {projects.data?.items.length === 0 && <Empty title={search ? 'No matching projects' : 'No projects yet'} />}
    <div className="project-grid">{projects.data?.items.map((project) => <Link key={project.id} className="panel project-card" to={`/org/${orgId}/projects/${project.id}`}>
      <span className="tile-icon"><FolderKanban size={20} /></span><h2>{project.name}</h2>
      {project.description && <p>{project.description}</p>}<div className="card-footer">Open board <ArrowRight size={16} /></div>
    </Link>)}</div>
    {projects.data && (offset > 0 || projects.data.total > 12) && <div className="actions pagination">
      <button className="button" disabled={!offset} onClick={() => setOffset(offset - 12)}>Previous</button>
      <span>Page {offset / 12 + 1} of {Math.max(1, Math.ceil(projects.data.total / 12))}</span>
      <button className="button" disabled={offset + 12 >= projects.data.total} onClick={() => setOffset(offset + 12)}>Next</button>
    </div>}
  </>;
}

export function Invitations() {
  const { org } = useOrg();
  return <>
    <div className="page-heading"><div><h1>Invitations</h1><p>Invite people to {org.organization.name}.</p></div></div>
    <InvitationSettings />
  </>;
}

export function InvitationSettings() {
  const { orgId } = useOrg();
  return <InvitationManager key={orgId} />;
}

const emailStates = {
  REQUESTED: 'Email requested',
  SUBMITTED: 'Submitted to mail provider. Delivery unconfirmed.',
  FAILED: 'Email request failed',
};
const invitationStates = { pending: 'Pending', accepted: 'Accepted', expired: 'Expired', revoked: 'Revoked' };

function InvitationManager() {
  const { org, orgId } = useOrg();
  const client = useQueryClient();
  const queryKey = orgKey(orgId, 'invitations');
  const path = orgPath(orgId) + '/invitations';
  const invitations = useQuery({
    queryKey, enabled: org.role !== 'MEMBER', queryFn: ({ signal }) => api<Invitation[]>(path, { signal }),
    refetchInterval: 60_000,
  });
  const refresh = () => Promise.all([
    client.invalidateQueries({ queryKey }), client.invalidateQueries({ queryKey: orgKey(orgId, 'onboarding') }),
  ]);
  const invite = useMutation({
    mutationFn: (data: object) => write<Invitation>(path, data),
    onSettled: refresh,
  });
  const recover = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'resend' | 'revoke' }) => action === 'resend' ?
      write<Invitation>(path + '/' + id + '/resend', {}) : api<undefined>(path + '/' + id, { method: 'DELETE' }),
    onSettled: refresh,
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    invite.mutate(Object.fromEntries(new FormData(form)), { onSuccess: () => form.reset() });
  }
  if (org.role === 'MEMBER') return <Empty title="Only organization owners and admins can manage invitations." />;
  return <>
    <section className="panel dashboard-section"><div className="section-heading"><h2>Send an invitation</h2></div>
      <form className="inline-form" onSubmit={submit}>
        <label>Email address<input name="email" type="email" required /></label>
        <label>Role<select name="role"><option value="MEMBER">Member</option>{org.role === 'OWNER' && <option value="ADMIN">Admin</option>}</select></label>
        <button className="button primary" disabled={invite.isPending || recover.isPending}><Mail size={16} /> Send invitation</button>
      </form>
      <ErrorNotice error={invite.error} />
      {invite.isSuccess && <p className="notice" role="status">Invitation email submitted. Delivery unconfirmed.</p>}
    </section>
    <section className="panel dashboard-section"><div className="section-heading"><h2>Invitation history</h2></div>
      <ErrorNotice error={invitations.error || recover.error} />{invitations.isPending && <Loading />}
      {recover.isSuccess && <p role="status">{recover.variables.action === 'resend' ?
        'Replacement email submitted. Delivery unconfirmed.' : 'Invitation revoked.'}</p>}
      {invitations.data?.length === 0 && <Empty title="No invitations yet" />}
      {!!invitations.data?.length && <div className="analytics-table-scroll" role="region" aria-label="Invitation history table" tabIndex={0}>
        <table className="analytics-table"><thead><tr>
          <th scope="col">Email</th><th scope="col">Role</th><th scope="col">Invitation</th>
          <th scope="col">Email request</th><th scope="col">Actions</th>
        </tr></thead><tbody>{invitations.data.map((invitation) => <tr key={invitation.id}>
          <th scope="row">{invitation.email}</th><td>{invitation.role.toLowerCase()}</td>
          <td><strong>{invitationStates[invitation.status]}</strong><br />
            {readableDate(invitation.acceptedAt ?? invitation.revokedAt ?? invitation.expiresAt)}</td>
          <td>{invitation.emailStatus ? emailStates[invitation.emailStatus] : 'No email request record'}
            {invitation.emailRequestedAt && <><br />{readableDate(invitation.emailRequestedAt)}</>}</td>
          <td><div className="actions">
            {(invitation.status === 'pending' || invitation.status === 'expired') &&
              <button className="button" disabled={recover.isPending || invite.isPending}
                onClick={() => recover.mutate({ id: invitation.id, action: 'resend' })}>Resend</button>}
            {invitation.status === 'pending' && <button className="button" disabled={recover.isPending || invite.isPending}
              onClick={() => recover.mutate({ id: invitation.id, action: 'revoke' })}>Revoke</button>}
          </div></td>
        </tr>)}</tbody></table>
      </div>}
    </section>
  </>;
}
