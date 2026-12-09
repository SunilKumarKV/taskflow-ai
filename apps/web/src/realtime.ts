import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { io } from 'socket.io-client';
import { apiUrl, ApiError, orgKey, realtimeToken, setAccessToken } from './api';
import { sessionKey } from './session';

type ProjectChange = { orgId: string; projectId: string; action: string; resourceId: string };
type Reply = { ok: true } | { ok: false; code: 'FORBIDDEN' | 'INVALID' | 'UNAVAILABLE' };

export function useRealtime(userId: string, orgId?: string, projectId?: string) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  useEffect(() => { navigateRef.current = navigate; }, [navigate]);

  useEffect(() => {
    if (!orgId) return;
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let usedToken: string | undefined;
    let attemptedRenewal = false;
    const socket = io(apiUrl, {
      autoConnect: false,
      transports: ['websocket'],
      auth: (send) => {
        void realtimeToken().then((token) => {
          if (closed) return;
          usedToken = token;
          send({ token });
        }).catch((error: unknown) => {
          if (closed) return;
          if (error instanceof ApiError && error.status === 401) endSession();
          else send({});
        });
      },
    });

    function invalidate(...keys: QueryKey[]) {
      for (const queryKey of keys) void client.invalidateQueries({ queryKey });
    }

    function catchUp(project?: string) {
      invalidate(orgKey(orgId!, 'notifications'), orgKey(orgId!, 'members'));
      if (!project) return;
      for (const resource of ['project', 'board', 'task', 'subtasks', 'labels', 'activity', 'comments', 'ai-insight-facts']) {
        invalidate(orgKey(orgId!, resource, project));
      }
      invalidate(orgKey(orgId!, 'projects'));
    }

    function retryLater(action: () => void) {
      clearTimeout(retry);
      retry = setTimeout(() => { if (!closed) action(); }, 1500);
    }

    function endSession() {
      closed = true;
      clearTimeout(retry);
      socket.disconnect();
      setAccessToken();
      client.clear();
      client.setQueryData(sessionKey, null);
    }

    function revokeOrganization() {
      socket.disconnect();
      client.removeQueries({ queryKey: orgKey(orgId!) });
      invalidate(['organizations', userId]);
      void navigateRef.current('/', { replace: true });
    }

    function subscribe(project?: string) {
      socket.timeout(5000).emit('subscribe', { orgId, projectId: project }, (error: Error | null, reply?: Reply) => {
        if (closed || !socket.connected) return;
        if (!error && reply?.ok) {
          catchUp(project);
        } else if (reply?.ok === false && reply.code === 'FORBIDDEN') {
          if (project) {
            catchUp(project);
            subscribe();
          } else revokeOrganization();
        } else if (reply?.ok !== false || reply.code !== 'INVALID') retryLater(() => subscribe(project));
      });
    }

    socket.on('connect', () => {
      clearTimeout(retry);
      attemptedRenewal = false;
      subscribe(projectId);
    });
    socket.on('connect_error', (error: Error & { data?: { code?: string } }) => {
      if (closed) return;
      if (error.data?.code === 'UNAUTHORIZED' && !attemptedRenewal) {
        attemptedRenewal = true;
        void realtimeToken(usedToken).then(() => {
          if (!closed) socket.connect();
        }).catch((failure: unknown) => {
          if (closed) return;
          if (failure instanceof ApiError && failure.status === 401) endSession();
          else retryLater(() => { attemptedRenewal = false; socket.connect(); });
        });
      } else if (error.data?.code === 'UNAUTHORIZED') endSession();
      else if (!socket.active) retryLater(() => socket.connect());
    });
    socket.on('disconnect', (reason) => {
      if (!closed && reason === 'io server disconnect') retryLater(() => socket.connect());
    });
    socket.on('session:ended', (event: { reason: string }) => {
      if (!closed && event.reason === 'revoked') endSession();
    });
    socket.on('access:revoked', (event: { orgId: string }) => {
      if (!closed && event.orgId === orgId) revokeOrganization();
    });
    socket.on('notifications:changed', (event: { orgId: string }) => {
      if (!closed && event.orgId === orgId) invalidate(orgKey(orgId, 'notifications'));
    });
    socket.on('project:changed', (event: ProjectChange) => {
      if (closed || event.orgId !== orgId || event.projectId !== projectId) return;
      invalidate(orgKey(orgId, 'activity', projectId));
      if (event.action === 'TASK_COMMENTED') {
        invalidate(orgKey(orgId, 'comments', projectId, event.resourceId));
      } else if (event.action.startsWith('TASK_')) {
        invalidate(orgKey(orgId, 'board', projectId), orgKey(orgId, 'task', projectId),
          orgKey(orgId, 'subtasks', projectId), orgKey(orgId, 'ai-insight-facts', projectId));
      } else if (event.action.startsWith('LABEL_')) {
        invalidate(orgKey(orgId, 'labels', projectId), orgKey(orgId, 'board', projectId), orgKey(orgId, 'task', projectId));
      } else {
        invalidate(orgKey(orgId, 'project', projectId), orgKey(orgId, 'projects'), orgKey(orgId, 'ai-insight-facts', projectId));
        if (event.action === 'PROJECT_DELETED') {
          invalidate(orgKey(orgId, 'board', projectId), orgKey(orgId, 'task', projectId), orgKey(orgId, 'subtasks', projectId),
            orgKey(orgId, 'comments', projectId), orgKey(orgId, 'labels', projectId));
          void navigateRef.current(`/org/${orgId}/projects`, { replace: true });
        }
      }
    });

    socket.connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [client, userId, orgId, projectId]);
}
