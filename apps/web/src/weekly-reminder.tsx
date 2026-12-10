import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, orgKey, write } from './api';
import { ErrorNotice, Loading } from './ui';

type Reminder = {
  enabled: boolean; weekday: number; minuteOfDay: number; timezone: string; nextAt: string | null;
};
const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function WeeklyReminderSettings({ orgId, projectId, path }: { orgId: string; projectId: string; path: string }) {
  const key = orgKey(orgId, 'weekly-reminder', projectId);
  const client = useQueryClient();
  const reminder = useQuery({ queryKey: key, queryFn: ({ signal }) => api<Reminder>(path, { signal }) });
  const save = useMutation({
    mutationFn: (settings: Pick<Reminder, 'enabled' | 'weekday' | 'minuteOfDay'>) => write<Reminder>(path, settings, 'PUT'),
    onSuccess: (saved) => client.setQueryData(key, saved),
  });
  return <section className="panel editor form-stack" aria-labelledby="weekly-reminder-title">
    <h2 id="weekly-reminder-title">Weekly report reminder</h2>
    {reminder.isPending && <Loading />}
    <ErrorNotice error={reminder.error || save.error} />
    {reminder.data && <ReminderForm key={JSON.stringify([
      reminder.data.enabled, reminder.data.weekday, reminder.data.minuteOfDay,
    ])} reminder={reminder.data} saving={save.isPending} onSave={save.mutate} />}
    {save.isSuccess && <p role="status">Reminder settings saved.</p>}
  </section>;
}

function ReminderForm({ reminder, saving, onSave }: {
  reminder: Reminder; saving: boolean;
  onSave: (settings: Pick<Reminder, 'enabled' | 'weekday' | 'minuteOfDay'>) => void;
}) {
  const [enabled, setEnabled] = useState(reminder.enabled);
  const [weekday, setWeekday] = useState(reminder.weekday);
  const time = [Math.floor(reminder.minuteOfDay / 60), reminder.minuteOfDay % 60]
    .map((value) => String(value).padStart(2, '0')).join(':');
  const [clock, setClock] = useState(time);
  const next = reminder.nextAt && new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium', timeStyle: 'short', timeZone: reminder.timezone,
  }).format(new Date(reminder.nextAt));
  return <form className="form-stack" onSubmit={(event) => {
    event.preventDefault();
    const [hour, minute] = clock.split(':').map(Number);
    onSave({ enabled, weekday, minuteOfDay: hour * 60 + minute });
  }}>
    <p className="muted">{next ? `Next reminder ${next} (${reminder.timezone})` : 'Reminders are off.'}</p>
    <label className="check"><input type="checkbox" checked={enabled}
      onChange={(event) => setEnabled(event.target.checked)} /> Enable in-app reminder</label>
    <div className="inline-form">
      <label>Weekday<select value={weekday} disabled={!enabled || saving}
        onChange={(event) => setWeekday(Number(event.target.value))}>
        {days.map((day, index) => <option value={index} key={day}>{day}</option>)}
      </select></label>
      <label>Local time ({reminder.timezone})<input required type="time" value={clock} disabled={!enabled || saving}
        onChange={(event) => setClock(event.target.value)} /></label>
      <button className="button primary" disabled={saving || !clock}>Save reminder</button>
    </div>
  </form>;
}
