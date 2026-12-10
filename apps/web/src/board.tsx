import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CalendarDays, ChevronDown, CircleDot, GripVertical, History, Plus, Sparkles } from 'lucide-react';
import { type DragEvent, type FormEvent, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  api, ApiError, type Board, boardKey, type Member, type Named, orgKey, orgPath, type Page, type Priority,
  type Project, projectPath, type Status, statusNames, statuses, type Task, write,
} from './api';
import { TaskComments } from './collaboration';
import { useOrg } from './organization-context';
import { readableDate } from './api';
import { Empty, ErrorNotice, Loading } from './ui';

type Move = { taskId: string; status: Status; position: number; expectedVersion: number };
type MoveResult = { task: Task; version: number };
const priorities: Priority[] = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'];

function placeTask(board: Board, move: Move, result?: MoveResult): Board {
  const original = board.columns.flatMap(({ tasks }) => tasks).find(({ id }) => id === move.taskId);
  if (!original) return board;
  return {
    ...board,
    version: result?.version ?? board.version,
    columns: board.columns.map((column) => {
      const tasks = column.tasks.filter(({ id }) => id !== move.taskId);
      if (column.status === move.status) {
        tasks.splice(move.position, 0, result?.task ?? { ...original, status: move.status });
      }
      return { ...column, tasks: tasks.map((task, position) => ({ ...task, position })) };
    }),
  };
}

function projectQuery(orgId: string, projectId: string) {
  return {
    queryKey: orgKey(orgId, 'project', projectId),
    queryFn: ({ signal }: { signal: AbortSignal }) => api<Project>(projectPath(orgId, projectId), { signal }),
  };
}

export function BoardPage() {
  const { orgId } = useOrg();
  const projectId = useParams().projectId!;
  return <Kanban key={orgId + '/' + projectId} orgId={orgId} projectId={projectId} />;
}

function Kanban({ orgId, projectId }: { orgId: string; projectId: string }) {
  const client = useQueryClient();
  const path = projectPath(orgId, projectId);
  const key = boardKey(orgId, projectId);
  const project = useQuery(projectQuery(orgId, projectId));
  const query = useQuery({ queryKey: key, queryFn: ({ signal }) => api<Board>(path + '/board', { signal }) });
  const lanes = query.data?.columns;
  const [creating, setCreating] = useState<Status | null>(null);
  const [moving, setMoving] = useState<Task | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [moved, setMoved] = useState('');
  const moveInFlight = useRef(false);
  const focusAfterMove = useRef<string | null>(null);
  const move = useMutation({
    mutationFn: ({ taskId, ...payload }: Move) => write<MoveResult>(path + '/tasks/' + taskId + '/move', payload),
    onMutate: async (payload) => {
      await client.cancelQueries({ queryKey: key, exact: true });
      const previous = client.getQueryData<Board>(key);
      if (previous) client.setQueryData(key, placeTask(previous, payload));
      return previous;
    },
    onError: (_error, _payload, previous) => {
      if (previous) client.setQueryData(key, previous);
    },
    onSuccess: (result, payload, previous) => {
      if (previous) client.setQueryData(key, placeTask(previous, payload, result));
      client.setQueryData(orgKey(orgId, 'task', projectId, result.task.id), result.task);
      setMoved(`${result.task.title} moved to ${statusNames[result.task.status]}.`);
    },
    onSettled: async () => {
      try {
        await Promise.all([
          client.invalidateQueries({ queryKey: key, exact: true }),
          client.invalidateQueries({ queryKey: orgKey(orgId, 'task', projectId) }),
          client.invalidateQueries({ queryKey: orgKey(orgId, 'activity', projectId) }),
        ]);
      } finally {
        moveInFlight.current = false;
        const focusId = focusAfterMove.current;
        focusAfterMove.current = null;
        if (focusId) requestAnimationFrame(() => document.getElementById('move-' + focusId)?.focus());
      }
    },
  });
  const create = useMutation({
    mutationFn: (payload: object) => write<Task>(path + '/tasks', payload),
    onSuccess: async () => {
      setCreating(null);
      await Promise.all([
        client.invalidateQueries({ queryKey: key, exact: true }),
        client.invalidateQueries({ queryKey: orgKey(orgId, 'activity', projectId) }),
        client.invalidateQueries({ queryKey: orgKey(orgId, 'onboarding') }),
      ]);
    },
  });

  function submitMove(taskId: string, status: Status, position: number) {
    if (!query.data || moveInFlight.current || create.isPending) return;
    moveInFlight.current = true;
    setMoving(null);
    setMoved('');
    move.mutate({ taskId, status, position, expectedVersion: query.data.version });
  }

  function drop(event: DragEvent, status: Status, before?: string) {
    event.preventDefault();
    event.stopPropagation();
    const taskId = event.dataTransfer.getData('text/plain');
    setDragging(null);
    const destination = lanes?.find((column) => column.status === status);
    if (!destination || taskId === before || !lanes?.some(({ tasks }) => tasks.some(({ id }) => id === taskId))) return;
    const others = destination.tasks.filter(({ id }) => id !== taskId);
    const position = before ? others.findIndex(({ id }) => id === before) : others.length;
    if (position >= 0) submitMove(taskId, status, position);
  }

  const route = `/org/${orgId}/projects/${projectId}`;
  return <>
    <Link className="back-link" to={`/org/${orgId}/projects`}><ArrowLeft size={16} /> Projects</Link>
    <div className="page-heading"><div><h1>{project.data?.name ?? 'Project board'}</h1>
      {project.data?.description && <p>{project.data.description}</p>}</div>
      <div className="actions"><Link className="button" to={route + '/ai'}><Sparkles size={17} /> Generate tasks</Link>
        <Link className="button" to={route + '/insights'}><Sparkles size={17} /> Project insights</Link>
        <Link className="button" to={route + '/tasks/import'}>Import CSV</Link>
        <Link className="button" to={route + '/weekly-report'}>Weekly Report</Link>
        <Link className="button" to={route + '/activity'}><History size={17} /> Project activity</Link>
        <button className="button primary" disabled={!lanes || move.isPending} onClick={() => setCreating('TODO')}><Plus size={18} /> New task</button></div></div>
    <ErrorNotice error={project.error || query.error} />
    {move.error instanceof ApiError && move.error.status === 409 ?
      <p className="notice error" role="alert">The board changed while you were moving the task. Its latest order has been requested. Try the move again.</p> :
      <ErrorNotice error={move.error} />}
    <span className="sr-only" role="status">{moved}</span>
    {query.isPending && <Loading />}
    {lanes && lanes.every(({ tasks }) => tasks.length === 0) && !creating && <section className="panel dashboard-section">
      <h2>Start with your first task</h2>
      <p className="muted">Use New task to add it yourself, or <Link className="text-link" to={route + '/ai'}>draft tasks with AI</Link>.
        You can edit and approve drafts before they are added to the board.</p>
    </section>}
    {creating && <form className="panel editor form-stack" onSubmit={(event) => {
      event.preventDefault();
      if (moveInFlight.current) return;
      const fields = new FormData(event.currentTarget);
      create.mutate({ title: String(fields.get('title')).trim(), status: creating, priority: fields.get('priority') });
    }}>
      <h2>New task in {statusNames[creating]}</h2>
      <label>Task title<input autoFocus name="title" maxLength={200} required /></label>
      <label>Priority<PrioritySelect /></label><ErrorNotice error={create.error} />
      <div className="actions"><button className="button primary" disabled={create.isPending || move.isPending}>Create task</button>
        <button type="button" className="button" onClick={() => setCreating(null)}>Cancel</button></div>
    </form>}
    {moving && lanes && <MoveForm key={moving.id} task={moving} columns={lanes}
      cancel={() => {
        setMoving(null);
        requestAnimationFrame(() => document.getElementById('move-' + moving.id)?.focus());
      }}
      submit={(status, position) => {
        focusAfterMove.current = moving.id;
        submitMove(moving.id, status, position);
      }} />}
    {lanes && <div className="kanban">
      {lanes.map(({ status, tasks }) => <section key={status} className={`lane ${dragging ? 'can-drop' : ''}`}
        aria-label={statusNames[status]} onDragOver={(event) => { if (dragging) event.preventDefault(); }} onDrop={(event) => drop(event, status)}>
        <div className="lane-heading"><span className={`status-dot ${status.toLowerCase()}`} /><h2>{statusNames[status]}</h2>
          <span className="count">{tasks.length}</span><button className="icon-button" aria-label={`Add task to ${statusNames[status]}`}
            disabled={move.isPending} onClick={() => setCreating(status)}><Plus size={17} /></button></div>
        <div className="lane-cards">
          {tasks.map((task) => <article className={`task-card ${dragging === task.id ? 'dragging' : ''}`} key={task.id}
            draggable={!move.isPending && !create.isPending}
            onDragStart={(event) => { event.dataTransfer.setData('text/plain', task.id); event.dataTransfer.effectAllowed = 'move'; setDragging(task.id); }}
            onDragEnd={() => setDragging(null)} onDrop={(event) => drop(event, status, task.id)}>
            <div className="task-meta"><span className={`priority ${task.priority.toLowerCase()}`}>{task.priority.toLowerCase()}</span><GripVertical size={15} aria-hidden="true" /></div>
            <Link className="task-title" to={route + '/tasks/' + task.id}>{task.title}</Link>
            {task.description && <p>{task.description}</p>}
            <div className="task-bottom">{task.deadline && <span><CalendarDays size={14} />{readableDate(task.deadline)}</span>}
              <button type="button" className="move-button" aria-label={`Move ${task.title}`} id={`move-${task.id}`} disabled={move.isPending || create.isPending}
                onClick={() => setMoving(task)}>Move <ChevronDown size={13} /></button></div>
          </article>)}
          {tasks.length === 0 && <p className="lane-empty">No tasks</p>}
        </div>
      </section>)}
    </div>}
  </>;
}

function MoveForm({ task, columns, cancel, submit }: {
  task: Task; columns: Board['columns']; cancel: () => void; submit: (status: Status, position: number) => void;
}) {
  const [status, setStatus] = useState(task.status);
  const [position, setPosition] = useState(task.position);
  const options = columns.find((column) => column.status === status)?.tasks.filter(({ id }) => id !== task.id) ?? [];
  return <form className="panel editor form-stack" onSubmit={(event) => { event.preventDefault(); submit(status, position); }}>
    <h2>Move {task.title}</h2>
    <label>Destination column<select autoFocus value={status} onChange={({ target }) => {
      const next = target.value as Status;
      setStatus(next);
      setPosition(columns.find((column) => column.status === next)?.tasks.filter(({ id }) => id !== task.id).length ?? 0);
    }}>{statuses.map((status) => <option value={status} key={status}>{statusNames[status]}</option>)}</select></label>
    <label>Position<select value={position} onChange={({ target }) => setPosition(Number(target.value))}>
      {options.map(({ id, title }, index) => <option value={index} key={id}>Before {title}</option>)}
      <option value={options.length}>At end</option>
    </select></label>
    <div className="actions"><button className="button primary">Move task</button><button type="button" className="button" onClick={cancel}>Cancel</button></div>
  </form>;
}

function PrioritySelect({ value = 'MEDIUM' }: { value?: Priority }) {
  return <select name="priority" defaultValue={value}>{priorities.map((priority) =>
    <option key={priority} value={priority}>{priority[0] + priority.slice(1).toLowerCase()}</option>)}</select>;
}

export function TaskDetail() {
  const { orgId } = useOrg();
  const { projectId, taskId } = useParams() as { projectId: string; taskId: string };
  return <TaskPanel key={orgId + '/' + projectId + '/' + taskId} orgId={orgId} projectId={projectId} taskId={taskId} />;
}

function TaskPanel({ orgId, projectId, taskId }: { orgId: string; projectId: string; taskId: string }) {
  const client = useQueryClient();
  const path = projectPath(orgId, projectId) + '/tasks/' + taskId;
  const route = `/org/${orgId}/projects/${projectId}`;
  const key = orgKey(orgId, 'task', projectId, taskId);
  const task = useQuery({ queryKey: key, queryFn: ({ signal }) => api<Task>(path, { signal }) });
  const children = useQuery({
    queryKey: orgKey(orgId, 'subtasks', projectId, taskId),
    queryFn: ({ signal }) => api<Page<Task>>(projectPath(orgId, projectId) + '/tasks?parentId=' + taskId, { signal }),
    enabled: task.isSuccess,
  });
  const members = useQuery({
    queryKey: orgKey(orgId, 'members'),
    queryFn: ({ signal }) => api<Member[]>(orgPath(orgId) + '/members', { signal }),
    enabled: task.isSuccess,
  });
  const labels = useQuery({
    queryKey: orgKey(orgId, 'labels', projectId),
    queryFn: async ({ signal }) => {
      const all: Named[] = [];
      let total: number;
      do {
        const page = await api<Page<Named>>(projectPath(orgId, projectId) + '/labels?limit=100&offset=' + all.length, { signal });
        all.push(...page.items);
        total = page.total;
        if (!page.items.length) break;
      } while (all.length < total);
      return all;
    },
    enabled: task.isSuccess,
  });
  const update = useMutation({
    mutationFn: (input: object) => write<Task>(path, input, 'PATCH'),
    onSuccess: async (value) => {
      client.setQueryData(key, value);
      await Promise.all([
        client.invalidateQueries({ queryKey: boardKey(orgId, projectId) }),
        client.invalidateQueries({ queryKey: orgKey(orgId, 'subtasks', projectId) }),
        client.invalidateQueries({ queryKey: orgKey(orgId, 'activity', projectId) }),
      ]);
    },
  });
  const add = useMutation({
    mutationFn: (title: string) => write<Task>(projectPath(orgId, projectId) + '/tasks', { title, parentId: taskId }),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: boardKey(orgId, projectId) }),
        client.invalidateQueries({ queryKey: orgKey(orgId, 'subtasks', projectId, taskId) }),
        client.invalidateQueries({ queryKey: orgKey(orgId, 'activity', projectId) }),
      ]);
    },
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const deadline = String(fields.get('deadline'));
    update.mutate({
      title: String(fields.get('title')).trim(), description: String(fields.get('description')).trim() || null,
      status: fields.get('status'), priority: fields.get('priority'),
      deadline: deadline ? new Date(deadline).toISOString() : null,
      ...(members.isSuccess ? { assigneeIds: fields.getAll('assigneeIds') } : {}),
      ...(labels.isSuccess ? { labelIds: fields.getAll('labelIds') } : {}),
    });
  }
  return <>
    <Link className="back-link" to={route}><ArrowLeft size={16} /> Back to board</Link>
    <ErrorNotice error={task.error} />{task.isPending && <Loading />}
    {task.data && <>
      <div className="page-heading"><div><h1>{task.data.title}</h1><p><CircleDot size={16} /> {statusNames[task.data.status]}</p></div></div>
      <div className="detail-grid">
        <form className="panel editor form-stack" onSubmit={submit}>
          <h2>Task details</h2>
          <label>Task title<input name="title" maxLength={200} required defaultValue={task.data.title} /></label>
          <label>Description<textarea name="description" rows={5} maxLength={5000} defaultValue={task.data.description ?? ''} /></label>
          <div className="field-grid"><label>Status<select name="status" defaultValue={task.data.status}>{statuses.map((status) =>
            <option key={status} value={status}>{statusNames[status]}</option>)}</select></label><label>Priority<PrioritySelect value={task.data.priority} /></label></div>
          <label>Deadline<input name="deadline" type="datetime-local" defaultValue={localDeadline(task.data.deadline)} /></label>
          <ErrorNotice error={members.error || labels.error} />
          {members.data && <fieldset><legend>Assignees</legend>{members.data.map(({ userId, user }) => <label className="check" key={userId}>
            <input type="checkbox" name="assigneeIds" value={userId} defaultChecked={task.data?.assigneeIds.includes(userId)} /> {user.email}</label>)}</fieldset>}
          {labels.data?.length ? <fieldset><legend>Labels</legend>{labels.data.map((label) => <label className="check" key={label.id}>
            <input type="checkbox" name="labelIds" value={label.id} defaultChecked={task.data?.labelIds.includes(label.id)} /> {label.name}</label>)}</fieldset> : null}
          <ErrorNotice error={update.error} />{update.isSuccess && <p className="notice" role="status">Task saved.</p>}
          <button className="button primary" disabled={update.isPending}>Save task</button>
        </form>
        <section className="panel editor"><h2>Subtasks</h2>
          {task.data.parentId && <Link className="text-link" to={route + '/tasks/' + task.data.parentId}>View parent task</Link>}
          <ErrorNotice error={children.error || add.error} />{children.isPending && <Loading />}
          {children.data?.items.length === 0 && <Empty title="No subtasks yet" />}
          {children.data?.items.map((child) => <Link className="dashboard-row" key={child.id} to={route + '/tasks/' + child.id}>{child.title}</Link>)}
          <form className="form-stack subtask-form" onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            add.mutate(String(new FormData(form).get('title')).trim(), { onSuccess: () => form.reset() });
          }}><label>Subtask title<input name="title" required maxLength={200} /></label>
            <button className="button" disabled={add.isPending}><Plus size={16} /> Add subtask</button></form>
        </section>
      </div>
      <TaskComments orgId={orgId} projectId={projectId} taskId={taskId} members={members.data} />
    </>}
  </>;
}

function localDeadline(value: string | null) {
  if (!value) return '';
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
