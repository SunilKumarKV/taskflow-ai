import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Sparkles } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, boardKey, orgKey, type Page, type Priority, type Project, projectPath, write } from './api';
import { useAiJob } from './ai-job';
import { useOrg } from './organization-context';
import { Empty, ErrorNotice, Loading } from './ui';

type Draft = { title: string; description: string; priority: Priority };
type Preview = { requestId: string; drafts: Draft[] };
type EditableDraft = Draft & { selected: boolean };
type HistoryItem = {
  id: string;
  status: keyof typeof historyStatus;
  draftCount: number | null;
  approvedCount: number | null;
  createdAt: string;
};

const historyStatus = {
  PENDING: 'Queued', RUNNING: 'Running', SUCCEEDED: 'Preview ready', INVALID_OUTPUT: 'Invalid drafts',
  PROVIDER_FAILED: 'Provider failed', TIMED_OUT: 'Timed out', INTERRUPTED: 'Interrupted',
};
const priorityOptions: Priority[] = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'];
const pageSize = 10;
const formatTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function AiTasksPage() {
  const { orgId } = useOrg();
  const { projectId } = useParams();
  if (!projectId) return null;
  return <AiTasks key={orgId + '/' + projectId} orgId={orgId} projectId={projectId} />;
}

function AiTasks({ orgId, projectId }: { orgId: string; projectId: string }) {
  const client = useQueryClient();
  const boardRoute = `/org/${orgId}/projects/${projectId}`;
  const projectUrl = projectPath(orgId, projectId);
  const path = projectUrl + '/ai/task-drafts';
  const historyKey = orgKey(orgId, 'ai-task-history', projectId);
  const [offset, setOffset] = useState(0);
  const [description, setDescription] = useState<string>();
  const [edited, setEdited] = useState<{ requestId: string; drafts: EditableDraft[] }>();
  const [savedRequestId, setSavedRequestId] = useState<string>();
  const project = useQuery({
    queryKey: orgKey(orgId, 'project', projectId),
    queryFn: ({ signal }) => api<Project>(projectUrl, { signal }),
  });
  const history = useQuery({
    queryKey: [...historyKey, offset],
    queryFn: ({ signal }) => api<Page<HistoryItem>>(`${path}?limit=${pageSize}&offset=${offset}`, { signal }),
    enabled: project.isSuccess,
    refetchInterval: (query) => query.state.data?.items.some(({ status }) => status === 'PENDING' || status === 'RUNNING') ? 5000 : false,
  });
  const generate = useAiJob<Preview, string>(
    orgId, projectId, (description) => write(path, { description }),
    async () => {
      setOffset(0);
      await client.invalidateQueries({ queryKey: historyKey });
    },
  );
  const result = generate.result;
  const preview = result && result.requestId !== savedRequestId ?
    edited?.requestId === result.requestId ? edited :
      { requestId: result.requestId, drafts: result.drafts.map((draft) => ({ ...draft, selected: true })) } :
    undefined;
  const save = useMutation({
    mutationFn: ({ requestId, drafts }: Preview) =>
      write<{ tasks: { id: string }[] }>(`${path}/${requestId}/approve`, { drafts }),
    onSuccess: async (_result, { requestId }) => {
      setSavedRequestId(requestId);
      await Promise.all([
        client.invalidateQueries({ queryKey: historyKey }),
        client.invalidateQueries({ queryKey: orgKey(orgId, 'onboarding') }),
        client.invalidateQueries({ queryKey: boardKey(orgId, projectId) }),
        client.invalidateQueries({ queryKey: orgKey(orgId, 'activity', projectId) }),
      ]);
    },
  });
  const text = description ?? (project.data?.description ?? '').slice(0, 4000);
  const selected = preview?.drafts.filter(({ selected }) => selected) ?? [];
  const busy = generate.busy || save.isPending;

  function updateDraft(index: number, changes: Partial<EditableDraft>) {
    if (!preview) return;
    setEdited({
      ...preview,
      drafts: preview.drafts.map((draft, draftIndex) => draftIndex === index ? { ...draft, ...changes } : draft),
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !text.trim()) return;
    save.reset();
    setEdited(undefined);
    generate.submit(text.trim());
  }

  function approve(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!preview || busy || !selected.length || selected.some(({ title }) => !title.trim())) return;
    save.mutate({
      requestId: preview.requestId,
      drafts: selected.map(({ title, description, priority }) => ({ title: title.trim(), description, priority })),
    });
  }

  return <>
    <Link className="back-link" to={boardRoute}><ArrowLeft size={16} /> Back to board</Link>
    <div className="page-heading"><div><h1>Generate task drafts</h1>
      {project.data && <p>{project.data.name}</p>}</div></div>
    <ErrorNotice error={project.error} />{project.isPending && <Loading />}
    {project.data && <>
      <form className="panel editor form-stack" onSubmit={submit}>
        <label>Project description<textarea rows={5} value={text} maxLength={4000} required disabled={busy}
          onChange={({ target }) => setDescription(target.value)} />
          <small>This description is sent to Gemini. Leave out confidential information.</small></label>
        <ErrorNotice error={generate.error} />
        {!generate.error && generate.busy && <p className="muted" role="status">
          {generate.state === 'running' ? 'Generating task drafts…' : 'Task drafts queued…'}
        </p>}
        <div className="actions"><button className="button primary" disabled={!text.trim() || busy}><Sparkles size={17} /> Generate drafts</button></div>
      </form>
      {preview && <form className="panel editor form-stack" onSubmit={approve}>
        <p className="muted" role="status">Drafts ready for review.</p>
        <div className="section-heading"><h2>Review drafts</h2><span className="muted">{selected.length} selected</span></div>
        {preview.drafts.map((draft, index) => <fieldset key={index} className="form-stack">
          <legend>Draft {index + 1}</legend>
          <label className="check"><input type="checkbox" checked={draft.selected} disabled={busy}
            onChange={({ target }) => updateDraft(index, { selected: target.checked })} /> Save this draft</label>
          <label>Task title<input value={draft.title} maxLength={200} required={draft.selected} disabled={busy || !draft.selected}
            onChange={({ target }) => updateDraft(index, { title: target.value })} /></label>
          <label>Task description<textarea value={draft.description} maxLength={5000} rows={3} disabled={busy || !draft.selected}
            onChange={({ target }) => updateDraft(index, { description: target.value })} /></label>
          <label>Priority<select value={draft.priority} disabled={busy || !draft.selected}
            onChange={({ target }) => updateDraft(index, { priority: target.value as Priority })}>
            {priorityOptions.map((priority) => <option key={priority} value={priority}>
              {priority[0] + priority.slice(1).toLowerCase()}</option>)}
          </select></label>
        </fieldset>)}
        <ErrorNotice error={save.error} />
        <div className="actions"><button className="button primary" disabled={busy || !selected.length ||
          selected.some(({ title }) => !title.trim())}><Check size={17} /> Save selected tasks</button></div>
      </form>}
      {save.isSuccess && <p className="notice" role="status">{save.data.tasks.length} saved to To do. <Link className="text-link" to={boardRoute}>Open board</Link></p>}
      <section className="panel editor">
        <div className="section-heading"><h2>Generation history</h2></div>
        <ErrorNotice error={history.error} />{history.isPending && <Loading />}
        {history.data?.total === 0 && <Empty title="No generation requests yet" />}
        {history.data?.items.map((item) => <article className="collaboration-row" key={item.id}>
          <header><strong>{item.approvedCount ? 'Tasks saved' : historyStatus[item.status]}</strong>
            <time dateTime={item.createdAt}>{formatTime.format(new Date(item.createdAt))}</time></header>
          {item.draftCount !== null && <p className="muted">
            {item.draftCount} suggested{item.approvedCount !== null && ` · ${item.approvedCount} saved`}
          </p>}
        </article>)}
        {history.data && (offset > 0 || history.data.total > pageSize) && <div className="actions pagination">
          <button className="button" disabled={!offset} onClick={() => setOffset(offset - pageSize)}>Previous</button>
          <span>Page {offset / pageSize + 1} of {Math.ceil(history.data.total / pageSize)}</span>
          <button className="button" disabled={offset + pageSize >= history.data.total} onClick={() => setOffset(offset + pageSize)}>Next</button>
        </div>}
      </section>
    </>}
  </>;
}
