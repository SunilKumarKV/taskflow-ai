export const apiUrl = (import.meta.env.VITE_API_URL || 'http://localhost:3000').replace(/\/$/, '');
const csrf = { 'X-CSRF-Protection': '1' };

export class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

let accessToken: string | undefined;
let renewal: Promise<void> | undefined;
let sessionGeneration = 0;

export function setAccessToken(token?: string) {
  sessionGeneration++;
  accessToken = token;
  renewal = undefined;
}

async function send<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body) headers.set('Content-Type', 'application/json');
  const response = await fetch(apiUrl + path, { ...options, headers, credentials: 'include' });
  if (!response.ok) {
    const error = await response.json().catch(() => ({})) as { message?: string | string[] };
    throw new ApiError(response.status, Array.isArray(error.message) ? error.message.join('. ') :
      error.message || `Request failed (${response.status})`);
  }
  if (response.status === 204) return undefined as T;
  if (response.status === 202) {
    const body = await response.text();
    return body ? JSON.parse(body) as T : undefined as T;
  }
  return response.json();
}

export function publicPost<T>(path: string, body?: object) {
  return send<T>(path, { method: 'POST', headers: csrf, body: body && JSON.stringify(body) });
}

async function refresh() {
  if (!renewal) {
    const generation = sessionGeneration;
    const pending = publicPost<{ accessToken: string }>('/auth/refresh').then(({ accessToken: token }) => {
      if (generation === sessionGeneration) accessToken = token;
    }).finally(() => { if (renewal === pending) renewal = undefined; });
    renewal = pending;
  }
  return renewal;
}

export async function realtimeToken(rejectedToken?: string) {
  const generation = sessionGeneration;
  if (!accessToken || accessToken === rejectedToken) await refresh();
  if (!accessToken || generation !== sessionGeneration) throw new ApiError(401, 'Session ended. Sign in again.');
  return accessToken;
}

export async function api<T>(path: string, options: RequestInit = {}) {
  const generation = sessionGeneration;
  if (!accessToken) await refresh();
  const request = (token: string) => {
    const headers = new Headers(options.headers);
    headers.set('Authorization', `Bearer ${token}`);
    return send<T>(path, { ...options, headers });
  };
  function currentToken() {
    if (generation !== sessionGeneration || !accessToken) throw new ApiError(401, 'Session ended. Sign in again.');
    return accessToken;
  }
  const sentToken = currentToken();
  try {
    return await request(sentToken);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 401 || generation !== sessionGeneration) throw error;
    if (sentToken === accessToken) await refresh();
    return request(currentToken());
  }
}

export function write<T>(path: string, body: object, method = 'POST') {
  return api<T>(path, { method, body: JSON.stringify(body) });
}

export function message(error: unknown) {
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.';
}

export type Role = 'OWNER' | 'ADMIN' | 'MEMBER';
export type Status = 'TODO' | 'IN_PROGRESS' | 'DONE';
export type Priority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
export const statuses: Status[] = ['TODO', 'IN_PROGRESS', 'DONE'];
export const statusNames: Record<Status, string> = { TODO: 'To do', IN_PROGRESS: 'In progress', DONE: 'Done' };
export type Account = { id: string; email: string };
export type Named = { id: string; name: string };
export type Membership = { role: Role; organization: Named };
export type Organization = Membership & { organization: Named & { timezone: string }; workspaces: Named[] };
export type Workspace = Named & { teams: Named[] };
export type Project = Named & { description: string | null; updatedAt: string };
export type Task = {
  id: string; projectId: string; title: string; description: string | null; status: Status;
  priority: Priority; position: number; parentId: string | null; deadline: string | null;
  assigneeIds: string[]; labelIds: string[];
};
export type Page<T> = { items: T[]; total: number; limit: number; offset: number };
export type Board = { projectId: string; version: number; columns: { status: Status; tasks: Task[] }[] };
export type Invitation = {
  id: string; email: string; role: Role; expiresAt: string;
  status: 'pending' | 'accepted' | 'expired' | 'revoked';
  acceptedAt: string | null; revokedAt: string | null; emailRequestedAt: string | null;
  emailStatus: 'REQUESTED' | 'SUBMITTED' | 'FAILED' | null;
};
export type Member = { userId: string; role: Role; user: { email: string } };
export const orgPath = (org: string) => `/organizations/${org}`;
export const orgKey = (org: string, ...parts: readonly unknown[]) => ['organization', org, ...parts] as const;
export const projectPath = (org: string, project: string) => `${orgPath(org)}/projects/${project}`;
export const boardKey = (org: string, project: string) => orgKey(org, 'board', project);

export function readableDate(date: string) {
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(date));
}
