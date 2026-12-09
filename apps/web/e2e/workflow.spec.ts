import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';

test('register, verify, create a task, and move it on the board', async ({ page, request, browser }) => {
  const suffix = randomUUID().slice(0, 8);
  const email = `workflow-${suffix}@example.test`;
  const teammate = `teammate-${suffix}@example.test`;
  const password = 'a strong Playwright testing password';
  const organization = `Studio ${suffix}`;
  const title = 'Publish the first milestone';
  async function emailCode(recipient: string, subject: string) {
    const mailbox = 'http://127.0.0.1:4080/?' + new URLSearchParams({ email: recipient, subject });
    await expect.poll(async () => (await request.get(mailbox)).status()).toBe(200);
    return (await request.get(mailbox)).text();
  }

  await page.goto('/register');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();

  await expect(page.getByRole('heading', { name: 'Verify your email' })).toBeVisible();
  const token = await emailCode(email, 'Verify your TaskFlow AI email');
  await page.getByLabel('Verification code').fill(token);
  await page.getByRole('button', { name: 'Verify email' }).click();
  await expect(page.getByRole('heading', { name: 'Email verified' })).toBeVisible();
  await page.getByRole('link', { name: 'Sign in', exact: true }).click();
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();

  await page.getByLabel('Organization name').fill(organization);
  await page.getByRole('button', { name: 'Create organization' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  const orgUrl = page.url();
  const rest = 'http://localhost:4300';
  expect((await request.post(rest + '/auth/register', { data: { email: teammate, password } })).status()).toBe(202);
  const teammateCode = await emailCode(teammate, 'Verify your TaskFlow AI email');
  expect((await request.post(rest + '/auth/verify-email', { data: { token: teammateCode } })).status()).toBe(204);
  await page.getByRole('link', { name: 'Invitations', exact: true }).click();
  await page.getByLabel('Email address').fill(teammate);
  await page.getByRole('button', { name: 'Send invitation' }).click();
  const invitation = await emailCode(teammate, 'Join a TaskFlow AI organization');

  const recipient = await browser.newPage();
  const subscribed = new Promise<void>((resolve) => {
    recipient.on('websocket', (connection) => {
      connection.on('framereceived', ({ payload }) => {
        if (typeof payload === 'string' && /^43[0-9]+\[\{"ok":true\}\]$/.test(payload)) resolve();
      });
    });
  });
  await recipient.goto(new URL('/sign-in', orgUrl).href);
  await recipient.getByLabel('Email address').fill(teammate);
  await recipient.getByLabel('Password').fill(password);
  await recipient.getByRole('button', { name: 'Sign in', exact: true }).click();
  await recipient.getByRole('link', { name: 'Accept invitation' }).click();
  await recipient.getByLabel('Invitation code').fill(invitation);
  await recipient.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(recipient.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await recipient.getByRole('link', { name: 'Notifications', exact: true }).click();
  await expect(recipient.getByText('No notifications yet')).toBeVisible();
  await subscribed;
  await page.goto(orgUrl);

  await page.getByRole('button', { name: 'New workspace' }).click();
  await page.getByLabel('Workspace name').fill('Design team');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page.getByRole('option', { name: 'Design team' })).toHaveCount(1);
  await page.getByLabel('Workspace', { exact: true }).selectOption({ label: 'Design team' });
  await expect(page.getByRole('heading', { name: 'Design team' })).toBeVisible();
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByLabel('Project name').fill('Product launch');
  await page.getByRole('button', { name: 'Create project' }).click();

  await expect(page.getByRole('heading', { name: 'Product launch' })).toBeVisible();
  await page.getByRole('button', { name: 'New task', exact: true }).click();
  await page.getByLabel('Task title').fill(title);
  await page.getByRole('button', { name: 'Create task' }).click();
  const todo = page.getByRole('region', { name: 'To do' });
  const inProgress = page.getByRole('region', { name: 'In progress' });
  const done = page.getByRole('region', { name: 'Done' });

  await todo.getByRole('link', { name: title }).click();
  await page.getByLabel('Description').fill('Review the launch checklist.');
  await page.getByRole('button', { name: 'Save task' }).click();
  await expect(page.getByText('Task saved.')).toBeVisible();
  await page.getByLabel('Comment', { exact: true }).fill('The launch checklist is ready for review.');
  await page.getByLabel('Mention a member').selectOption({ label: teammate });
  await page.getByRole('button', { name: 'Add mention' }).click();
  await page.getByRole('button', { name: 'Post comment' }).click();
  await expect(page.getByText('The launch checklist is ready for review.', { exact: true })).toBeVisible();
  await expect(recipient.getByText(email + ' mentioned you', { exact: true })).toBeVisible();
  await recipient.getByRole('button', { name: 'Mark as read' }).click();
  await expect(recipient.getByText('Read', { exact: true })).toBeVisible();
  await recipient.getByRole('link', { name: title, exact: true }).click();
  await expect(recipient.getByText('The launch checklist is ready for review.', { exact: true })).toBeVisible();
  await recipient.close();
  await page.getByRole('link', { name: 'Back to board' }).click();

  await page.getByRole('link', { name: 'Project activity' }).click();
  await expect(page.getByText('commented on the task', { exact: false })).toBeVisible();
  await page.getByRole('link', { name: 'Back to board' }).click();

  const move = todo.getByRole('button', { name: 'Move ' + title });
  await move.focus();
  await move.press('Enter');
  await expect(page.getByLabel('Destination column')).toBeFocused();
  await page.getByLabel('Destination column').selectOption('IN_PROGRESS');
  const confirm = page.getByRole('button', { name: 'Move task', exact: true });
  await confirm.focus();
  await confirm.press('Enter');
  await expect(inProgress.getByRole('link', { name: title })).toBeVisible();
  await expect(page.getByText(title + ' moved to In progress.')).toHaveCount(1);

  await expect(inProgress.getByRole('button', { name: 'Move ' + title })).toBeEnabled();
  await inProgress.locator('article').dragTo(done);
  await expect(done.getByRole('link', { name: title })).toBeVisible();
  await expect(page.getByText(title + ' moved to Done.')).toHaveCount(1);

  let release!: () => void;
  const failure = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/tasks/*/move', async (route) => {
    await failure;
    await route.fulfill({ status: 500, json: { message: 'Move failed for this test' },
      headers: { 'Access-Control-Allow-Origin': 'http://localhost:4173', 'Access-Control-Allow-Credentials': 'true' } });
  });
  try {
    await done.getByRole('button', { name: 'Move ' + title }).click();
    await page.getByLabel('Destination column').selectOption('TODO');
    await confirm.click();
    await expect(todo.getByRole('link', { name: title })).toBeVisible();
  } finally { release(); }
  await expect(page.getByRole('alert')).toContainText('Move failed for this test');
  await expect(done.getByRole('link', { name: title })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(done.getByRole('link', { name: title })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await expect(page.getByLabel('Organization', { exact: true })).toContainText(organization);
  await page.getByRole('link', { name: 'New organization' }).click();
  await page.getByLabel('Organization name').fill('Other ' + suffix);
  await page.getByRole('button', { name: 'Create organization' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await expect(page.getByText('No projects yet')).toBeVisible();
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.getByLabel('Organization', { exact: true }).selectOption({ label: organization });
  await expect(page.getByRole('link', { name: /Product launch/ })).toBeVisible();

  await page.getByRole('link', { name: /Product launch/ }).click();
  const taskHref = await done.getByRole('link', { name: title }).getAttribute('href');
  const taskApi = rest + taskHref!.replace('/org/', '/organizations/');
  await page.getByRole('link', { name: 'Project insights' }).click();
  await expect(page.getByRole('heading', { name: 'Current progress' })).toBeVisible();

  let bearer = '';
  const jobId = randomUUID();
  let polls = 0;
  let facts: object;
  const cors = { 'Access-Control-Allow-Origin': 'http://localhost:4173', 'Access-Control-Allow-Credentials': 'true' };
  await page.route('**/ai/insights', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    bearer = route.request().headers().authorization;
    facts = await (await route.fetch({ method: 'GET' })).json();
    await route.fulfill({ status: 202, headers: cors, json: { jobId, state: 'queued' } });
  });
  await page.route('**/ai/jobs/' + jobId, async (route) => {
    const state = ['queued', 'running', 'completed'][Math.min(polls++, 2)];
    await route.fulfill({
      status: 200, headers: cors,
      json: state === 'completed' ? {
        jobId, state, result: {
          ...facts, report: { summary: 'Launch tasks are complete.', progress: 'The checklist has been reviewed.',
            suggestedPriorities: [], potentialDelays: [] },
          taskReferences: [],
        },
      } : { jobId, state },
    });
  });
  await page.getByRole('button', { name: 'Generate report' }).click();
  await expect(page.getByText('Report queued…', { exact: true })).toBeVisible();
  await expect(page.getByText('Generating a report…', { exact: true })).toBeVisible();
  await expect(page.getByText('Launch tasks are complete.', { exact: true })).toBeVisible();
  expect((await request.patch(taskApi, {
    headers: { Authorization: bearer }, data: { status: 'TODO' },
  })).status()).toBe(200);
  await expect(page.getByText(/Project data changed since this report/)).toBeVisible();

});
