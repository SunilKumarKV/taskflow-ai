import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { boardKey, orgKey, projectPath, write } from './api';
import { useOrg } from './organization-context';
import { ErrorNotice } from './ui';

type CsvRow = {
  row: number;
  title: string;
  errors: string[];
  task?: { description?: string; status: string; priority: string; deadline?: string };
};
type Preview = { rows: CsvRow[]; validCount: number };
type Upload = { csv: string; key: string; name: string };

export function TaskImportPage() {
  const { orgId } = useOrg();
  const { projectId } = useParams();
  return <TaskImport key={orgId + '/' + projectId} orgId={orgId} projectId={projectId!} />;
}

function TaskImport({ orgId, projectId }: { orgId: string; projectId: string }) {
  const client = useQueryClient();
  const path = projectPath(orgId, projectId) + '/tasks/import';
  const board = `/org/${orgId}/projects/${projectId}`;
  const current = useRef(0);
  const [upload, setUpload] = useState<Upload>();
  const [fileError, setFileError] = useState('');
  const preview = useMutation({ mutationFn: (csv: string) => write<Preview>(path + '/preview', { csv }) });
  const confirm = useMutation({
    mutationFn: ({ csv, key }: Upload) => write<{ importedCount: number }>(path, { csv, key }),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: boardKey(orgId, projectId) }),
        client.invalidateQueries({ queryKey: orgKey(orgId, 'activity', projectId) }),
        client.invalidateQueries({ queryKey: orgKey(orgId, 'onboarding') }),
      ]);
    },
  });

  async function choose(file: File | undefined) {
    const request = ++current.current;
    setUpload(undefined);
    setFileError('');
    preview.reset();
    confirm.reset();
    if (!file) return;
    if (file.size > 16 * 1024) {
      setFileError('CSV must be 16 KiB or smaller.');
      return;
    }
    try {
      const csv = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (current.current !== request) return;
      setUpload({ csv, key: crypto.randomUUID(), name: file.name });
      preview.mutate(csv);
    } catch {
      if (current.current === request) setFileError('Use a readable UTF-8 CSV file.');
    }
  }

  const data = preview.data;
  return <>
    <Link className="back-link" to={board}>Back to board</Link>
    <div className="page-heading"><h1>Import CSV</h1>
      <a className="button" href="/task-import-example.csv" download>Download example CSV</a></div>
    <section className="panel editor form-stack">
      <label>CSV file<input type="file" accept=".csv,text/csv" disabled={confirm.isPending} onChange={(event) => {
        const input = event.currentTarget;
        void choose(input.files?.[0]);
        input.value = '';
      }} /></label>
      <p className="muted">Upload a UTF-8 CSV up to 16 KiB with up to 100 task rows. Fix any errors in the file and upload it again.</p>
      {fileError && <p className="notice error" role="alert">{fileError}</p>}
      <ErrorNotice error={preview.error || confirm.error} />
      {preview.isPending && <p role="status">Validating CSV…</p>}
      {confirm.data && <p role="status">{confirm.data.importedCount} {confirm.data.importedCount === 1 ? 'task' : 'tasks'} imported. <Link className="text-link" to={board}>Open board</Link></p>}
      {data && <section className="form-stack">
        <h2>Import preview</h2>
        <p>{upload?.name} · {data.validCount} valid · {data.rows.length - data.validCount} with errors</p>
        <div className="analytics-table-scroll" role="region" aria-label="CSV preview rows" tabIndex={0}>
          <table className="analytics-table"><thead><tr>
            <th scope="col">Row</th><th scope="col">Title and description</th><th scope="col">Status</th>
            <th scope="col">Priority</th><th scope="col">Due date (UTC)</th><th scope="col">Validation</th>
          </tr></thead><tbody>{data.rows.map(({ row, title, task, errors }) => <tr key={row}>
            <th scope="row">{row}</th><td className="csv-preview-text"><strong>{title || 'Untitled'}</strong>
              {task?.description && <div className="muted">{task.description}</div>}</td>
            <td>{task?.status ?? '—'}</td><td>{task?.priority ?? '—'}</td>
            <td>{task?.deadline ? new Date(task.deadline).toISOString().replace('T', ' ').replace('.000Z', '') : '—'}</td>
            <td className="csv-preview-text">{errors.length ? errors.join(' ') : 'Valid'}</td>
          </tr>)}</tbody></table>
        </div>
        <div><button className="button primary" disabled={confirm.isPending || confirm.isSuccess || data.validCount !== data.rows.length}
          onClick={() => upload && confirm.mutate(upload)}>Import {data.validCount} {data.validCount === 1 ? 'task' : 'tasks'}</button></div>
      </section>}
    </section>
  </>;
}
