import { useMutation, useQuery } from '@tanstack/react-query';
import { api, orgKey, projectPath } from './api';

type JobResult<T> = { state: 'completed'; result: T };
type JobStatus<T> = { state: 'queued' | 'running' } | JobResult<T> | { state: 'failed'; error: string };
type StartResponse<T> = { state: 'queued'; jobId: string } | JobResult<T>;

export function useAiJob<T, Input>(
  orgId: string, projectId: string, start: (input: Input) => Promise<StartResponse<T>>,
  onSubmitted?: () => void | Promise<void>,
) {
  const submit = useMutation({ mutationFn: start, onSuccess: onSubmitted });
  const jobId = submit.data?.state === 'queued' ? submit.data.jobId : undefined;
  const job = useQuery({
    queryKey: orgKey(orgId, 'ai-job', projectId, jobId),
    queryFn: ({ signal }) => api<JobStatus<T>>(`${projectPath(orgId, projectId)}/ai/jobs/${jobId}`, { signal }),
    enabled: !!jobId,
    refetchInterval: (query) => {
      const state = query.state.data?.state;
      return query.state.status === 'error' || state === 'completed' || state === 'failed' ? false : 2000;
    },
  });
  const status = submit.data?.state === 'completed' ? submit.data : job.data;
  const state = status?.state ?? (jobId ? 'queued' : undefined);
  return {
    submit: submit.mutate,
    state,
    busy: submit.isPending || (!job.error && (state === 'queued' || state === 'running')),
    result: status?.state === 'completed' ? status.result : undefined,
    error: submit.error || job.error || (status?.state === 'failed' ? new Error(status.error) : null),
  };
}
