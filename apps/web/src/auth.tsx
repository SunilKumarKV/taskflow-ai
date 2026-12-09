import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check, Columns3, FolderKanban, MailCheck } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { type Account, api, publicPost, setAccessToken } from './api';
import { sessionKey } from './session';
import { Brand, ErrorNotice } from './ui';

const screens = {
  register: { title: 'Create your account', help: 'Get your projects and team in one place.', action: 'Create account', endpoint: '/auth/register' },
  'sign-in': { title: 'Welcome back', help: 'Sign in to your TaskFlow workspace.', action: 'Sign in', endpoint: '/auth/login' },
  verify: { title: 'Verify your email', help: 'Enter the verification code from your email.', action: 'Verify email', endpoint: '/auth/verify-email' },
  forgot: { title: 'Forgot your password?', help: 'We’ll send a reset code to your email address.', action: 'Send reset code', endpoint: '/auth/forgot-password' },
  reset: { title: 'Set a new password', help: 'Enter the code from your email and choose a new password.', action: 'Reset password', endpoint: '/auth/reset-password' },
} as const;

type Screen = keyof typeof screens;

export function AuthScreen({ screen }: { screen: Screen }) {
  const navigate = useNavigate();
  const location = useLocation();
  const client = useQueryClient();
  const info = screens[screen];
  const [verified, setVerified] = useState(false);
  const mutation = useMutation({
    mutationFn: (data: object) => publicPost<{ accessToken: string }>(info.endpoint, data),
    onSuccess: async (result) => {
      if (screen === 'sign-in') {
        setAccessToken(result.accessToken);
        try {
          const account = await api<Account>('/auth/me');
          await client.cancelQueries();
          client.removeQueries();
          client.setQueryData(sessionKey, account);
          const from = (location.state as { from?: string } | null)?.from;
          navigate(from?.startsWith('/') && !from.startsWith('//') ? from : '/', { replace: true });
        } catch (error) {
          setAccessToken();
          throw error;
        }
      } else if (screen === 'register') navigate('/verify');
      else if (screen === 'forgot') navigate('/reset', { state: { sent: true } });
      else setVerified(true);
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    mutation.mutate(Object.fromEntries(new FormData(event.currentTarget)));
  }

  return <div className="auth-layout">
    <main className="auth-main">
      <Brand />
      <div className="auth-content">
        {screen !== 'sign-in' && screen !== 'register' && <Link className="back-link" to="/sign-in"><ArrowLeft size={16} /> Back to sign in</Link>}
        {verified ? <>
          <span className="auth-icon"><Check size={24} /></span>
          <h1>{screen === 'verify' ? 'Email verified' : 'Password updated'}</h1>
          <p>You can now sign in to TaskFlow AI.</p>
          <Link className="button primary full" to="/sign-in">Sign in <ArrowRight size={17} /></Link>
        </> : <>
          <span className="auth-icon">{screen === 'verify' ? <MailCheck size={23} /> : <FolderKanban size={23} />}</span>
          <h1>{info.title}</h1><p>{info.help}</p>
          {screen === 'reset' && (location.state as { sent?: boolean } | null)?.sent &&
            <p className="notice" role="status">If the account exists, a reset code has been sent.</p>}
          <form onSubmit={submit} className="form-stack">
            {(screen === 'register' || screen === 'sign-in' || screen === 'forgot') &&
              <label>Email address<input name="email" type="email" placeholder="you@example.com" autoComplete="email" required /></label>}
            {(screen === 'verify' || screen === 'reset') &&
              <label>{screen === 'verify' ? 'Verification code' : 'Reset code'}
                <input name="token" autoComplete="one-time-code" spellCheck={false} required /></label>}
            {(screen === 'register' || screen === 'sign-in' || screen === 'reset') &&
              <label>{screen === 'reset' ? 'New password' : 'Password'}
                <input name="password" type="password" minLength={12} required
                  autoComplete={screen === 'sign-in' ? 'current-password' : 'new-password'} />
                {screen !== 'sign-in' && <small>Use at least 12 characters.</small>}</label>}
            {screen === 'sign-in' && <Link className="auth-forgot" to="/forgot">Forgot password?</Link>}
            <ErrorNotice error={mutation.error} />
            <button className="button primary full" disabled={mutation.isPending}>{info.action} <ArrowRight size={17} /></button>
          </form>
          {screen === 'sign-in' && <p className="auth-footer">New to TaskFlow? <Link to="/register">Create an account</Link><br /><Link to="/verify">Verify your email</Link></p>}
          {screen === 'register' && <p className="auth-footer">Already have an account? <Link to="/sign-in">Sign in</Link></p>}
          {screen === 'forgot' && <p className="auth-footer">Already have a code? <Link to="/reset">Reset your password</Link></p>}
        </>}
      </div>
    </main>
    <aside className="auth-aside" aria-hidden="true">
      <div className="auth-art"><div className="art-window"><div className="art-header"><Columns3 size={21} /><i /><i /><i /></div>
        <div className="art-columns">{[0, 1, 2].map((column) => <div key={column}><b />{Array.from({ length: column === 1 ? 3 : 2 }, (_, item) =>
          <div className="art-card" key={item}><span /><span /><em /></div>)}</div>)}</div>
      </div></div>
    </aside>
  </div>;
}
