import type { ReactNode } from 'react';
import { Layers3 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { message } from './api';

export function Brand() {
  return <Link className="brand" to="/" aria-label="TaskFlow AI home"><span className="brand-mark"><Layers3 size={19} /></span>TaskFlow <span>AI</span></Link>;
}

export function ErrorNotice({ error }: { error: unknown }) {
  if (!error) return null;
  return <p className="notice error" role="alert">{message(error)}</p>;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty"><h3>{title}</h3>{children}</div>;
}

export function Loading() {
  return <p className="muted loading" role="status">Loading…</p>;
}
