import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { type Account, api, ApiError, publicPost, setAccessToken } from './api';

export const sessionKey = ['session'] as const;
export function useSession() {
  return useQuery({
    queryKey: sessionKey,
    queryFn: async ({ signal }) => {
      try { return await api<Account>('/auth/me', { signal }); }
      catch (error) {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }
    },
    staleTime: Infinity,
  });
}
export function useSignOut() {
  const client = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: () => publicPost('/auth/logout'),
    onSuccess: async () => {
      setAccessToken();
      await client.cancelQueries();
      client.clear();
      client.setQueryData(sessionKey, null);
      navigate('/sign-in', { replace: true });
    },
  });
}
