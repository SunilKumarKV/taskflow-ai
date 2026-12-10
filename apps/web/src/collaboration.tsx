import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Bell, Check, History, MessageSquare } from 'lucide-react';
import { type FormEvent, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, type Member, orgKey, orgPath, type Page, projectPath, readableDate, write } from './api';
import { useOrg } from './organization-context';
import { Empty, ErrorNotice, Loading } from './ui';

type Author = { id: string; email: string };
type Comment = { id: string; body: string; mentionIds: string[]; author: Author; createdAt: string };
type Notification = {
  id: string; readAt: string | null; createdAt: string;
  comment: { id: string; projectId: string; taskId: string; author: Author; task: { title: string } } | null;
  reminderProject: { id: string; name: string } | null;
  reportFrom: string | null; reportTo: string | null;
};
type NotificationPage = Page<Notification> & { unreadCount: number };
const activityLabels = {
  PROJECT_CREATED: 'created the project', PROJECT_UPDATED: 'updated the project', PROJECT_DELETED: 'deleted the project',
  TASK_CREATED: 'created the task', TASK_UPDATED: 'updated the task', TASK_MOVED: 'moved the task',
  TASK_DELETED: 'deleted the task', TASK_COMMENTED: 'commented on the task',
  LABEL_CREATED: 'created the label', LABEL_UPDATED: 'renamed the label', LABEL_DELETED: 'deleted the label',
} as const;
type Activity = {
  id: string; actorEmail: string; createdAt: string; action: keyof typeof activityLabels; resourceName: string;
};
const pageSize = 20;

function Pager({ total, offset, change }: { total: number; offset: number; change: (offset: number) => void }) {
  if (total <= pageSize && !offset) return null;
  return <div className="actions pagination">
    <button className="button" disabled={offset === 0} onClick={() => change(Math.max(0, offset - pageSize))}>Previous</button>
    <span>Page {offset / pageSize + 1} of {Math.max(1, Math.ceil(total / pageSize))}</span>
    <button className="button" disabled={offset + pageSize >= total} onClick={() => change(offset + pageSize)}>Next</button>
  </div>;
}

export function TaskComments({ orgId, projectId, taskId, members }: {
  orgId: string; projectId: string; taskId: string; members?: Member[];
}) {
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [mention, setMention] = useState('');
  const client = useQueryClient();
  const path = projectPath(orgId, projectId) + '/tasks/' + taskId + '/comments';
  const key = orgKey(orgId, 'comments', projectId, taskId);
  const draft = useRef<{ requestId: string; body: string; mentionIds: string[] } | null>(null);
  const comments = useQuery({
    queryKey: [...key, offset],
    queryFn: ({ signal }) => api<Page<Comment>>(`${path}?limit=${pageSize}&offset=${offset}`, { signal }),
  });
  const post = useMutation({
    mutationFn: (input: NonNullable<typeof draft.current>) => write<Comment>(path, input),
    onSuccess: async () => {
      draft.current = null;
      setOffset(0);
      setSelected([]);
      setMention('');
      await Promise.all([
        client.invalidateQueries({ queryKey: key }),
        client.invalidateQueries({ queryKey: orgKey(orgId, 'activity', projectId) }),
      ]);
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (post.isPending) return;
    const form = event.currentTarget;
    const body = String(new FormData(form).get('body')).trim();
    if (!body) return;
    const mentionIds = [...selected].sort();
    if (draft.current?.body !== body || draft.current.mentionIds.join(',') !== mentionIds.join(',')) {
      draft.current = { requestId: crypto.randomUUID(), body, mentionIds };
    }
    post.mutate(draft.current, { onSuccess: () => form.reset() });
  }

  function memberName(id: string) {
    return members?.find(({ userId }) => userId === id)?.user.email;
  }

  return <section className="panel editor collaboration-section">
    <div className="section-heading"><h2><MessageSquare size={17} /> Comments</h2></div>
    <form className="form-stack" onSubmit={submit}>
      <label>Comment<textarea name="body" required maxLength={4000} rows={3} disabled={post.isPending} /></label>
      {members?.length ? <div className="inline-form mention-picker"><label>Mention a member
        <select value={mention} onChange={({ target }) => setMention(target.value)} disabled={post.isPending || selected.length >= 25}>
          <option value="">Choose a member</option>
          {members.filter(({ userId }) => !selected.includes(userId)).map(({ userId, user }) =>
            <option value={userId} key={userId}>{user.email}</option>)}
        </select></label>
        <button type="button" className="button" disabled={!mention || post.isPending || selected.length >= 25}
          onClick={() => { setSelected([...selected, mention]); setMention(''); }}>Add mention</button></div> : null}
      {selected.length > 0 && <ul className="mention-list" aria-label="Selected mentions">{selected.map((id) =>
        <li key={id}><button type="button" className="button" aria-label={`Remove mention ${memberName(id) ?? id}`}
          disabled={post.isPending} onClick={() => setSelected(selected.filter((item) => item !== id))}>
          @{memberName(id) ?? id} ×</button></li>)}</ul>}
      <ErrorNotice error={post.error} />
      <button className="button primary" disabled={post.isPending}>Post comment</button>
    </form>
    <ErrorNotice error={comments.error} />{comments.isPending && <Loading />}
    {comments.data?.total === 0 && <Empty title="No comments yet" />}
    {comments.data?.items.map((comment) => <article className="collaboration-row" key={comment.id}>
      <header><strong>{comment.author.email}</strong><time dateTime={comment.createdAt}>{readableDate(comment.createdAt)}</time></header>
      <p className="comment-body">{comment.body}</p>
      {comment.mentionIds.some((id) => memberName(id)) && <p className="muted">
        {comment.mentionIds.map(memberName).filter(Boolean).map((email) => `@${email}`).join(' · ')}
      </p>}
    </article>)}
    {comments.data && <Pager total={comments.data.total} offset={offset} change={setOffset} />}
  </section>;
}

export function Notifications() {
  const { orgId } = useOrg();
  return <NotificationInbox key={orgId} orgId={orgId} />;
}

function NotificationInbox({ orgId }: { orgId: string }) {
  const [offset, setOffset] = useState(0);
  const [unread, setUnread] = useState(false);
  const client = useQueryClient();
  const key = orgKey(orgId, 'notifications');
  const path = orgPath(orgId) + '/notifications';
  const inbox = useQuery({
    queryKey: [...key, unread, offset],
    queryFn: ({ signal }) => api<NotificationPage>(`${path}?limit=${pageSize}&offset=${offset}&unread=${unread}`, { signal }),
  });
  const read = useMutation({
    mutationFn: (id: string) => api<Notification>(`${path}/${id}/read`, { method: 'PATCH' }),
    onSuccess: () => client.invalidateQueries({ queryKey: key }),
  });
  return <>
    <div className="page-heading"><div><h1>Notifications</h1>
      <p><Bell size={16} /> {inbox.data ? `${inbox.data.unreadCount} unread` : 'Task mentions'}</p></div>
      <label className="check"><input type="checkbox" checked={unread} onChange={({ target }) => {
        setUnread(target.checked); setOffset(0);
      }} /> Unread only</label></div>
    <ErrorNotice error={inbox.error || read.error} />{inbox.isPending && <Loading />}
    {inbox.data?.total === 0 && <Empty title={unread ? 'No unread notifications' : 'No notifications yet'} />}
    {inbox.data && inbox.data.items.length > 0 && <section className="panel editor" aria-label="Notification inbox">
      {inbox.data.items.map((notification) => {
        const { comment, reminderProject, reportFrom, reportTo } = notification;
        const base = `/org/${orgId}/projects/`;
        const reminder = reminderProject && reportFrom && reportTo;
        return <article className="collaboration-row" key={notification.id}>
          <header><strong>{comment ? `${comment.author.email} mentioned you` : 'Weekly report reminder'}</strong>
            <time dateTime={notification.createdAt}>{readableDate(notification.createdAt)}</time></header>
          {comment && <Link className="text-link" to={`${base}${comment.projectId}/tasks/${comment.taskId}`}>{comment.task.title}</Link>}
          {reminder && <Link className="text-link" to={`${base}${reminderProject.id}/weekly-report?${new URLSearchParams({
            from: reportFrom, to: reportTo,
          })}`}>{reminderProject.name} · {reportFrom} to {reportTo}</Link>}
          <div className="actions">{notification.readAt ? <span className="muted">Read</span> :
            <button className="button" disabled={read.isPending} onClick={() => read.mutate(notification.id)}><Check size={16} /> Mark as read</button>}</div>
        </article>;
      })}
    </section>}
    {inbox.data && <Pager total={inbox.data.total} offset={offset} change={setOffset} />}
  </>;
}

export function ProjectActivity() {
  const { orgId } = useOrg();
  const projectId = useParams().projectId!;
  return <ActivityFeed key={orgId + '/' + projectId} orgId={orgId} projectId={projectId} />;
}

function ActivityFeed({ orgId, projectId }: { orgId: string; projectId: string }) {
  const [offset, setOffset] = useState(0);
  const feed = useQuery({
    queryKey: orgKey(orgId, 'activity', projectId, offset),
    queryFn: ({ signal }) => api<Page<Activity>>(`${projectPath(orgId, projectId)}/activity?limit=${pageSize}&offset=${offset}`, { signal }),
  });
  return <>
    <Link className="back-link" to={`/org/${orgId}/projects/${projectId}`}><ArrowLeft size={16} /> Back to board</Link>
    <div className="page-heading"><div><h1>Project activity</h1><p><History size={16} /> Recent changes to this project.</p></div></div>
    <ErrorNotice error={feed.error} />{feed.isPending && <Loading />}
    {feed.data?.total === 0 && <Empty title="No activity yet" />}
    {!!feed.data?.items.length && <section className="panel editor" aria-label="Activity feed">
      {feed.data.items.map((item) => <article className="collaboration-row" key={item.id}>
        <header><p><strong>{item.actorEmail}</strong> {activityLabels[item.action]} <strong>{item.resourceName}</strong>.</p>
          <time dateTime={item.createdAt}>{readableDate(item.createdAt)}</time></header>
      </article>)}
    </section>}
    {feed.data && <Pager total={feed.data.total} offset={offset} change={setOffset} />}
  </>;
}
