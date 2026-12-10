import { TaskImportPage } from './task-import';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Bell, Building2, ChartNoAxesColumnIncreasing, FolderKanban, LayoutDashboard, LogOut, Mail, Menu, Plus, Settings, X } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import {
  Link, Navigate, NavLink, Outlet, Route, Routes, useLocation, useMatch, useNavigate, useOutletContext, useParams,
} from 'react-router-dom';
import { type Account, ApiError, api, type Membership, type Named, type Organization, orgKey, orgPath, write } from './api';
import { AuthScreen } from './auth';
import { AnalyticsPage } from './analytics';
import { AiTasksPage } from './ai-tasks';
import { PlanUsagePage } from './plan-usage';
import { WeeklyReportPage } from './weekly-report';
import { ProjectInsightsPage } from './project-insights';
import { useSession, useSignOut } from './session';
import { useRealtime } from './realtime';
import type { OrgContext } from './organization-context';
import { BoardPage, TaskDetail } from './board';
import { Notifications, ProjectActivity } from './collaboration';
import { Dashboard, Invitations, Projects, WorkspacePage } from './organization';
import { Brand, ErrorNotice, Loading } from './ui';

const supportAddress = import.meta.env.VITE_SUPPORT_EMAIL?.trim();
const feedbackHref = supportAddress && /^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(supportAddress)
  ? `mailto:${supportAddress}`
  : undefined;

const organizationsKey = (account: Account) => ['organizations', account.id] as const;

function Protected() {
  const session = useSession();
  const location = useLocation();
  if (session.isPending) return <Loading />;
  if (session.error) return <main className="standalone"><ErrorNotice error={session.error} /><button className="button" onClick={() => void session.refetch()}>Retry</button></main>;
  if (!session.data) return <Navigate to="/sign-in" state={{ from: location.pathname + location.search }} replace />;
  return <Shell account={session.data} />;
}

function Shell({ account }: { account: Account }) {
  const orgId = useMatch('/org/:orgId/*')?.params.orgId;
  const projectId = useMatch('/org/:orgId/projects/:projectId/*')?.params.projectId;
  useRealtime(account.id, orgId, projectId);
  const location = useLocation();
  const navigate = useNavigate();
  const [menu, setMenu] = useState(false);
  const signOut = useSignOut();
  const memberships = useQuery({
    queryKey: organizationsKey(account),
    queryFn: ({ signal }) => api<Membership[]>('/organizations', { signal }),
  });
  const active = memberships.data?.find(({ organization }) => organization.id === orgId);
  const prefix = orgId ? `/org/${orgId}` : '';
  return <div className="shell">
    <header className="mobile-header"><Brand /><button className="icon-button" aria-label={menu ? 'Close navigation' : 'Open navigation'}
      aria-expanded={menu} onClick={() => setMenu(!menu)}>{menu ? <X size={20} /> : <Menu size={20} />}</button></header>
    <aside className={`sidebar ${menu ? 'sidebar-open' : ''}`}>
      <div className="desktop-brand"><Brand /></div>
      <div className="sidebar-org">
        <span className="org-avatar"><Building2 size={19} /></span>
        <label><span className="switch-label">Organization</span><select aria-label="Organization" value={active?.organization.id || ''}
          onChange={({ target }) => { setMenu(false); navigate(`/org/${target.value}`); }}>
          <option value="" disabled>Select organization</option>
          {memberships.data?.map(({ organization }) => <option key={organization.id} value={organization.id}>{organization.name}</option>)}
        </select></label>
      </div>
      <ErrorNotice error={memberships.error} />
      <nav aria-label="Main navigation" onClick={() => setMenu(false)}>
        {active && <>
          <NavLink to={prefix} end><LayoutDashboard size={18} /> Dashboard</NavLink>
          <NavLink to={prefix + '/projects'}><FolderKanban size={18} /> Projects</NavLink>
          <NavLink to={prefix + '/analytics'}><ChartNoAxesColumnIncreasing size={18} /> Analytics</NavLink>
          <NavLink to={prefix + '/notifications'}><Bell size={18} /> Notifications</NavLink>
          {active.role !== 'MEMBER' && <>
            <NavLink to={prefix + '/invitations'}><Mail size={18} /> Invitations</NavLink>
            <NavLink to={prefix + '/settings'}><Settings size={18} /> Settings</NavLink>
          </>}
        </>}
        <NavLink to="/organizations/new"><Plus size={18} /> New organization</NavLink>
        <NavLink to="/invitations/accept"><Mail size={18} /> Accept invitation</NavLink>
        {feedbackHref && <a href={feedbackHref}><Mail size={18} /> Send feedback</a>}
      </nav>
      <div className="sidebar-bottom">
        <ErrorNotice error={signOut.error} />
        <div className="account"><span className="avatar">{account.email.slice(0, 2).toUpperCase()}</span>
          <div><b>{account.email.split('@')[0]}</b><small>{account.email}</small></div>
          <button className="icon-button" aria-label="Sign out" title="Sign out" disabled={signOut.isPending} onClick={() => signOut.mutate()}><LogOut size={18} /></button>
        </div>
      </div>
    </aside>
    <div className="shell-main">
      {location.pathname === '/' && memberships.isPending ? <Loading /> :
        location.pathname === '/' && memberships.data?.length ?
          <Navigate to={`/org/${memberships.data[0].organization.id}`} replace /> :
          <Outlet context={account} />}
    </div>
  </div>;
}

function OrganizationLayout() {
  const orgId = useParams().orgId!;
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const org = useQuery({
    queryKey: orgKey(orgId, 'summary'),
    queryFn: ({ signal }) => api<Organization>(orgPath(orgId), { signal }),
  });
  const workspaceId = pathname.match(/\/workspaces\/([^/]+)/)?.[1] ?? '';
  if (org.isPending) return <Loading />;
  if (!org.data) return <main className="content"><ErrorNotice error={org.error} /><Link className="button" to="/">Back to organizations</Link></main>;
  return <>
    <header className="topbar">
      <span className="breadcrumb"><Building2 size={16} /> {org.data.organization.name}</span>
      <label className="workspace-switch"><span>Workspace</span><select aria-label="Workspace" value={workspaceId} onChange={({ target }) =>
        navigate(target.value ? `/org/${orgId}/workspaces/${target.value}` : `/org/${orgId}`)}>
        <option value="">All workspaces</option>
        {org.data.workspaces.map((workspace) => <option value={workspace.id} key={workspace.id}>{workspace.name}</option>)}
      </select></label>
    </header>
    <main className="content"><Outlet context={{ org: org.data, orgId } satisfies OrgContext} /></main>
  </>;
}

function Onboarding({ accept = false }: { accept?: boolean }) {
  const account = useOutletContext<Account>();
  const navigate = useNavigate();
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: async (value: string) => accept ?
      (await write<{ organizationId: string }>('/organizations/invitations/accept', { token: value })).organizationId :
      (await write<Named>('/organizations', { name: value })).id,
    onSuccess: async (id) => {
      await Promise.all([
        client.invalidateQueries({ queryKey: organizationsKey(account) }),
        client.invalidateQueries({ queryKey: orgKey(id, 'onboarding') }),
      ]);
      navigate(`/org/${id}`);
    },
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    mutation.mutate(String(new FormData(event.currentTarget).get('value')).trim());
  }
  return <main className="content"><section className="panel onboarding">
    <span className="auth-icon">{accept ? <Mail /> : <Building2 />}</span>
    <h1>{accept ? 'Accept an invitation' : 'Create an organization'}</h1>
    <p className="muted">{accept ? 'Enter the code sent to your verified email address. If the link expired or was revoked, ask your workspace admin for a fresh invite.' : 'Give your team a place to organize projects and workspaces.'}</p>
    <form className="form-stack" onSubmit={submit}>
      <label>{accept ? 'Invitation code' : 'Organization name'}<input name="value" required maxLength={100} /></label>
      {accept && mutation.error instanceof ApiError && mutation.error.status === 404 ?
        <p className="notice error" role="alert">This invitation is unavailable. It may have expired, been revoked, or been replaced. Ask your workspace admin for a fresh invite.</p> :
        <ErrorNotice error={mutation.error} />}
      <button className="button primary" disabled={mutation.isPending}>{accept ? 'Accept invitation' : 'Create organization'} <ArrowRight size={16} /></button>
    </form>
  </section></main>;
}

export default function App() {
  return <Routes>
    {(['register', 'sign-in', 'verify', 'forgot', 'reset'] as const).map((screen) =>
      <Route path={screen} key={screen} element={<AuthScreen key={screen} screen={screen} />} />)}
    <Route element={<Protected />}>
      <Route index element={<Onboarding />} />
      <Route path="organizations/new" element={<Onboarding key="new" />} />
      <Route path="invitations/accept" element={<Onboarding accept key="accept" />} />
      <Route path="org/:orgId" element={<OrganizationLayout />}>
        <Route index element={<Dashboard />} />
        <Route path="projects" element={<Projects />} />
        <Route path="analytics" element={<AnalyticsPage />} />
        <Route path="settings" element={<PlanUsagePage />} />
        <Route path="projects/:projectId" element={<BoardPage />} />
        <Route path="projects/:projectId/ai" element={<AiTasksPage />} />
        <Route path="projects/:projectId/weekly-report" element={<WeeklyReportPage />} />
        <Route path="projects/:projectId/insights" element={<ProjectInsightsPage />} />
        <Route path="projects/:projectId/activity" element={<ProjectActivity />} />
        <Route path="notifications" element={<Notifications />} />
        <Route path="projects/:projectId/tasks/import" element={<TaskImportPage />} />
        <Route path="projects/:projectId/tasks/:taskId" element={<TaskDetail />} />
        <Route path="workspaces/:workspaceId" element={<WorkspacePage />} />
        <Route path="invitations" element={<Invitations />} />
      </Route>
    </Route>
    <Route path="*" element={<main className="standalone"><Brand /><h1>Page not found</h1><Link className="button" to="/">Back to TaskFlow</Link></main>} />
  </Routes>;
}
