import { useEffect, useState } from 'react';

type ConnectionState = 'loading' | 'connected' | 'unavailable';

function getHealthUrl(apiUrl: string | undefined): string | null {
  if (!apiUrl) {
    return null;
  }

  try {
    return new URL('/health', apiUrl).toString();
  } catch {
    return null;
  }
}

const healthUrl = getHealthUrl(import.meta.env.VITE_API_URL);

function App() {
  const [connectionState, setConnectionState] =
    useState<ConnectionState>('loading');

  useEffect(() => {
    const endpoint = healthUrl;
    if (!endpoint) {
      setConnectionState('unavailable');
      return;
    }

    const controller = new AbortController();

    async function checkHealth(url: string): Promise<void> {
      try {
        const response = await fetch(url, {
          signal: controller.signal,
        });
        const result: unknown = await response.json();
        const connected =
          response.ok &&
          typeof result === 'object' &&
          result !== null &&
          'status' in result &&
          result.status === 'ok';

        setConnectionState(connected ? 'connected' : 'unavailable');
      } catch {
        if (!controller.signal.aborted) {
          setConnectionState('unavailable');
        }
      }
    }

    void checkHealth(endpoint);
    return () => controller.abort();
  }, []);

  const connectionDetails = {
    loading: {
      label: 'Checking connection',
      dot: 'bg-amber-400 animate-pulse',
      text: 'text-amber-700',
    },
    connected: {
      label: 'Connected',
      dot: 'bg-emerald-500',
      text: 'text-emerald-700',
    },
    unavailable: {
      label: 'Unavailable',
      dot: 'bg-rose-500',
      text: 'text-rose-700',
    },
  }[connectionState];

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-6 py-16 text-white">
      <section className="w-full max-w-3xl">
        <div className="mb-16 flex items-center justify-between">
          <a
            className="flex items-center gap-3 text-lg font-semibold tracking-tight"
            href="/"
          >
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-500 text-sm font-bold">
              T
            </span>
            TaskFlow AI
          </a>
          <div
            aria-live="polite"
            className={`flex items-center gap-2 rounded-full bg-white px-3 py-1.5 text-sm font-medium ${connectionDetails.text}`}
          >
            <span
              aria-hidden="true"
              className={`h-2 w-2 rounded-full ${connectionDetails.dot}`}
            />
            {connectionDetails.label}
          </div>
        </div>

        <div className="max-w-2xl">
          <p className="mb-5 text-sm font-semibold uppercase tracking-[0.2em] text-indigo-300">
            A clearer way to work
          </p>
          <h1 className="text-5xl font-semibold leading-tight tracking-tight sm:text-6xl">
            Bring your team&apos;s work into focus.
          </h1>
          <p className="mt-6 max-w-xl text-lg leading-8 text-slate-300">
            TaskFlow AI is your home for thoughtful, organized teamwork.
            We&apos;re building a calmer way to move projects forward.
          </p>
        </div>
      </section>
    </main>
  );
}

export default App;

