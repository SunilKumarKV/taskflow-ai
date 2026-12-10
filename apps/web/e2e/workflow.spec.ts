import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

test('release smoke: auth, invitations, tenant isolation, board persistence and queued AI approval', async ({ page, request, browser }, testInfo) => {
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
  const navigation = page.getByRole('navigation', { name: 'Main navigation' });
  const checklist = page.getByRole('region', { name: 'Get started' });
  await expect(checklist.getByText('0 of 3 complete')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Send feedback' })).toHaveAttribute('href', 'mailto:pilot@example.test');
  const orgUrl = page.url();
  const rest = 'http://localhost:4300';
  expect((await request.post(rest + '/auth/register', { data: { email: teammate, password } })).status()).toBe(202);
  const teammateCode = await emailCode(teammate, 'Verify your TaskFlow AI email');
  expect((await request.post(rest + '/auth/verify-email', { data: { token: teammateCode } })).status()).toBe(204);
  await page.getByRole('link', { name: 'Invitations', exact: true }).click();
  await page.getByLabel('Email address').fill(teammate);
  await page.getByRole('button', { name: 'Send invitation' }).click();
  const invitation = await emailCode(teammate, 'Join a TaskFlow AI organization');
  await navigation.getByRole('link', { name: 'Dashboard', exact: true }).click();
  await expect(checklist.getByText('1 of 3 complete')).toBeVisible();

  const recipient = await browser.newPage(process.env.PORTFOLIO_VIDEO === '1' ? {
    recordVideo: { dir: testInfo.outputPath('teammate') },
  } : {});
  let teammateReceivedMove = false;
  const subscribed = new Promise<void>((resolve) => {
    recipient.on('websocket', (connection) => {
      connection.on('framereceived', ({ payload }) => {
        if (typeof payload !== 'string') return;
        if (payload.includes('"project:changed"') && payload.includes('"TASK_MOVED"')) teammateReceivedMove = true;
        if (/^43[0-9]+\[\{"ok":true\}\]$/.test(payload)) resolve();
      });
    });
  });
  await recipient.goto(new URL('/sign-in', orgUrl).href);
  await recipient.getByLabel('Email address').fill(teammate);
  await recipient.getByLabel('Password').fill(password);
  const recipientLogin = recipient.waitForResponse((response) => response.url() === rest + '/auth/login');
  await recipient.getByRole('button', { name: 'Sign in', exact: true }).click();
  const { accessToken: recipientToken } = await (await recipientLogin).json();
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
  await expect(checklist.getByText('1 of 3 complete')).toBeVisible();
  await navigation.getByRole('link', { name: 'Dashboard', exact: true }).click();
  await checklist.getByRole('link', { name: 'Create project' }).click();
  await page.getByLabel('Project name').fill('Product launch');
  await page.getByRole('button', { name: 'Create project' }).click();

  await expect(page.getByRole('heading', { name: 'Product launch' })).toBeVisible();
  await page.getByRole('link', { name: 'draft tasks with AI' }).click();
  await expect(page.getByLabel('Project description')).toBeVisible();
  await page.getByRole('link', { name: 'Back to board' }).click();
  await navigation.getByRole('link', { name: 'Dashboard', exact: true }).click();
  await expect(checklist.getByText('2 of 3 complete')).toBeVisible();
  await checklist.getByRole('link', { name: 'Open project' }).click();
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
  await page.getByRole('link', { name: 'Back to board' }).click();

  await page.getByRole('link', { name: 'Project activity' }).click();
  await expect(page.getByText('commented on the task', { exact: false })).toBeVisible();
  await page.getByRole('link', { name: 'Back to board' }).click();

  await recipient.getByRole('link', { name: 'Back to board' }).click();
  const teammateTodo = recipient.getByRole('region', { name: 'To do' });
  const teammateInProgress = recipient.getByRole('region', { name: 'In progress' });
  await expect(teammateTodo.getByRole('link', { name: title })).toBeVisible();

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
  await expect.poll(() => teammateReceivedMove).toBe(true);
  await expect(teammateInProgress.getByRole('link', { name: title })).toBeVisible();
  await expect(teammateTodo.getByRole('link', { name: title })).toHaveCount(0);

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
  await expect(checklist.getByText('0 of 3 complete')).toBeVisible();
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByLabel('Project name').fill('Private roadmap');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { name: 'Private roadmap' })).toBeVisible();
  const privateProjectUrl = page.url();
  const privateApiPath = new URL(privateProjectUrl).pathname.replace('/org/', '/organizations/');
  const impostor = { Authorization: `Bearer ${recipientToken}` };
  expect((await request.get(rest + privateApiPath + '/board', { headers: impostor })).status()).toBe(404);
  expect((await request.get(rest + privateApiPath.split('/projects/')[0] + '/onboarding', { headers: impostor })).status()).toBe(404);
  expect((await request.post(rest + privateApiPath + '/tasks', {
    headers: impostor, data: { title: 'Unauthorized task' },
  })).status()).toBe(404);
  const deniedOrganization = recipient.waitForResponse((response) =>
    response.url() === rest + privateApiPath.split('/projects/')[0] && response.status() === 404);
  await recipient.goto(privateProjectUrl);
  await deniedOrganization;
  await expect(recipient.getByRole('heading', { name: 'Private roadmap' })).toHaveCount(0);
  await recipient.close();
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.getByLabel('Organization', { exact: true }).selectOption({ label: organization });
  await expect(checklist.getByText('3 of 3 complete')).toBeVisible();
  await page.reload();
  await expect(checklist.getByText('3 of 3 complete')).toBeVisible();
  await expect(page.getByRole('link', { name: /Product launch/ })).toBeVisible();

  await page.getByRole('link', { name: /Product launch/ }).click();
  const taskHref = await done.getByRole('link', { name: title }).getAttribute('href');
  const taskApi = rest + taskHref!.replace('/org/', '/organizations/');
  await page.getByRole('link', { name: 'Project insights' }).click();
  await expect(page.getByRole('heading', { name: 'Current progress' })).toBeVisible();

  const reportResponse = page.waitForResponse((response) =>
    response.url().endsWith('/ai/insights') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Generate report' }).click();
  const reportSubmission = await reportResponse;
  expect(reportSubmission.status()).toBe(202);
  expect(await reportSubmission.json()).toMatchObject({ state: 'queued', jobId: expect.any(String) });
  const bearer = (await reportSubmission.request().allHeaders()).authorization;
  await expect(page.getByText('Generating a report…', { exact: true })).toBeVisible();
  await expect(page.getByText('Launch tasks are complete.', { exact: true })).toBeVisible();
  expect((await request.patch(taskApi, {
    headers: { Authorization: bearer }, data: { status: 'TODO' },
  })).status()).toBe(200);
  await expect(page.getByText(/Project data changed since this report/)).toBeVisible();

  await page.getByRole('link', { name: 'Back to board' }).click();
  await page.getByRole('link', { name: 'Generate tasks' }).click();
  await page.getByLabel('Project description').fill('Prepare and review a launch plan.');
  const draftResponse = page.waitForResponse((response) =>
    response.url().endsWith('/ai/task-drafts') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Generate drafts' }).click();
  const draftSubmission = await draftResponse;
  expect(draftSubmission.status()).toBe(202);
  const { jobId } = await draftSubmission.json();
  expect(jobId).toMatch(/^[0-9a-f-]{36}$/i);
  await expect(page.getByRole('heading', { name: 'Review drafts' })).toBeVisible();
  await page.getByRole('group', { name: 'Draft 1' }).getByLabel('Task title').fill('Approve the release checklist');
  await page.getByRole('group', { name: 'Draft 2' }).getByLabel('Save this draft').uncheck();
  await page.getByRole('button', { name: 'Save selected tasks' }).click();
  await expect(page.getByText(/1 saved to To do/)).toBeVisible();
  await page.getByRole('link', { name: 'Open board' }).click();
  await page.reload();
  await expect(todo.getByRole('link', { name: 'Approve the release checklist' })).toBeVisible();
  await expect(todo.getByRole('link', { name: 'Schedule a review' })).toHaveCount(0);

  await page.getByRole('link', { name: 'Weekly Report', exact: true }).click();
  const reportText = page.getByRole('textbox', { name: 'Report text' });
  await expect(reportText).toBeVisible();
  await page.getByLabel('From', { exact: true }).fill(new Date(Date.now() - 86_400_000).toISOString().slice(0, 10));
  await page.getByLabel('Through', { exact: true }).fill(new Date().toISOString().slice(0, 10));
  await page.getByRole('button', { name: 'Preview report' }).click();
  await expect(reportText).toHaveValue(new RegExp(title));
  expect(await reportText.inputValue()).not.toContain('The launch checklist is ready for review.');
  const draftReport = page.getByRole('button', { name: 'Draft an introduction with AI' });
  await page.route('**/weekly-report/draft', (route) => route.fulfill({
    status: 503, json: { message: 'Demo provider unavailable' },
    headers: { 'Access-Control-Allow-Origin': 'http://localhost:4173', 'Access-Control-Allow-Credentials': 'true' },
  }));
  await draftReport.click();
  await expect(page.getByRole('alert')).toContainText('AI drafting is unavailable');
  await expect(reportText).toHaveValue(new RegExp(title));
  await page.unroute('**/weekly-report/draft');
  await draftReport.click();
  await page.getByRole('button', { name: 'Add introduction' }).click();
  await expect(reportText).toHaveValue(/The team completed 1 item during this period/);
  const editedReport = (await reportText.inputValue()).replace('The team completed', 'We completed');
  await reportText.fill(editedReport);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByRole('button', { name: 'Copy plain text' }).click();
  await expect(page.getByText('Report copied.')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(editedReport);
  const firstSave = page.waitForResponse((response) => response.url().endsWith('/weekly-report/snapshot') &&
    response.request().method() === 'PUT');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByText('Draft saved.')).toBeVisible();
  const savedReport = await firstSave;
  const authorization = await savedReport.request().headerValue('authorization');
  const snapshot = await savedReport.json() as { from: string; to: string; version: number };
  await page.reload();
  await expect(reportText).toHaveValue(editedReport);
  const history = page.getByRole('region', { name: 'Saved weekly reports' });
  await expect(history.getByRole('row', { name: new RegExp(email) })).toBeVisible();

  const competingText = editedReport + '\n\nA teammate saved an update.';
  expect((await request.put(savedReport.url(), {
    headers: { Authorization: authorization! }, data: { from: snapshot.from, to: snapshot.to, version: snapshot.version, text: competingText },
  })).status()).toBe(200);
  const localEdit = editedReport + '\n\nReady for client review.';
  await reportText.fill(localEdit);
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('alert')).toContainText('Someone saved a newer version');
  await expect(reportText).toHaveValue(localEdit);
  await page.getByRole('button', { name: 'Review latest saved version' }).click();
  await expect(page.getByLabel('Latest saved text')).toHaveValue(competingText);
  await page.getByRole('button', { name: 'Keep my edits and use this version' }).click();
  await expect(reportText).toHaveValue(localEdit);
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByText('Draft saved.')).toBeVisible();
  await history.getByRole('link').click();
  await expect(reportText).toHaveValue(localEdit);
  await page.setViewportSize({ width: 1280, height: 1000 });
  const historyScreenshot = testInfo.outputPath('weekly-report-history.png');
  await page.screenshot({ path: historyScreenshot, fullPage: true });
  await testInfo.attach('weekly-report-history', { path: historyScreenshot, contentType: 'image/png' });
  await page.setViewportSize({ width: 390, height: 844 });
  const reminder = page.getByRole('region', { name: 'Weekly report reminder' });
  await expect(reminder.getByText('Reminders are off.')).toBeVisible();
  await reminder.getByLabel('Enable in-app reminder').check();
  await reminder.getByLabel('Weekday').selectOption('3');
  await reminder.getByLabel('Local time').fill('11:45');
  await reminder.getByRole('button', { name: 'Save reminder' }).click();
  await expect(reminder.getByText(/Next reminder.*UTC/)).toBeVisible();
  await page.reload();
  await expect(reminder.getByLabel('Weekday')).toHaveValue('3');
  await expect(reminder.getByLabel('Local time')).toHaveValue('11:45');
  await reminder.getByLabel('Enable in-app reminder').uncheck();
  await reminder.getByRole('button', { name: 'Save reminder' }).click();
  await expect(reminder.getByText('Reminders are off.')).toBeVisible();
  const samplePath = testInfo.outputPath('weekly-client-report.txt');
  await writeFile(samplePath, editedReport);
  await testInfo.attach('weekly-client-report', { path: samplePath, contentType: 'text/plain' });

  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.getByRole('link', { name: 'Analytics', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Analytics', exact: true })).toBeVisible();
  await expect(page.getByRole('row', { name: /Product launch/ })).toContainText('0%');
  await expect(page.getByLabel('Analytics totals').getByText('Completed in range')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Open tasks by assignee' })).toBeVisible();
  await page.getByLabel('Project', { exact: true }).selectOption({ label: 'Product launch' });
  const filteredReport = page.waitForResponse((response) =>
    response.url().includes('/analytics?') && new URL(response.url()).searchParams.has('projectId'));
  await page.getByRole('button', { name: 'Apply filters' }).click();
  expect(await (await filteredReport).json()).toMatchObject({
    summary: { completedInRange: 1, open: 2, unassignedOpen: 2 },
  });
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Plan & Usage' })).toBeVisible();
  await expect(page.getByText('Free plan', { exact: true })).toBeVisible();
  const invitations = page.getByRole('region', { name: 'Invitation history table' });
  const acceptedInvite = invitations.getByRole('row', { name: new RegExp(teammate) });
  await expect(acceptedInvite).toContainText('Accepted');
  await expect(acceptedInvite).toContainText('Delivery unconfirmed.');
  const plan = page.getByRole('region', { name: 'Plan usage table' });
  await expect(plan.getByRole('row', { name: 'Projects 1 5 Available' })).toBeVisible();
  await expect(plan.getByRole('row', { name: 'Active members 2 10 Available' })).toBeVisible();
  await expect(plan.getByRole('row', { name: 'AI requests today 3 20 Available' })).toBeVisible();

  await page.goto(new URL(taskHref!, orgUrl).href);
  await page.getByRole('link', { name: 'Back to board' }).click();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole('link', { name: 'Import CSV' }).click();
  await expect(page.getByRole('link', { name: 'Download example CSV' })).toHaveAttribute('href', '/task-import-example.csv');
  const upload = page.getByLabel('CSV file');
  const example = 'Name,Title,Work notes,Status,Priority,Deadline\nReview launch copy,Internal name,"Check headlines, links, and accessibility.",IN_PROGRESS,HIGH,2027-01-15';
  const rejected = '\nSchedule a review,Internal name,Share an agenda,BLOCKED,MEDIUM,';
  const csv = (content: string) => ({ name: 'launch-tasks.csv', mimeType: 'text/csv', buffer: Buffer.from(content) });
  const mappingPanel = page.getByRole('region', { name: 'Map columns' });
  async function mapColumns() {
    const fields = mappingPanel.getByRole('combobox');
    await expect(fields.nth(0)).toHaveValue('');
    await expect(fields.nth(4)).toHaveValue('5');
    await expect(mappingPanel.getByText('Multiple matches in columns 1, 2.')).toBeVisible();
    await fields.nth(0).selectOption('0');
    await fields.nth(1).selectOption('2');
    await mappingPanel.getByRole('button', { name: 'Preview mapped rows' }).click();
  }
  await upload.setInputFiles(csv(example + rejected));
  await mapColumns();
  await expect(page.getByRole('heading', { name: 'Import preview' })).toBeVisible();
  await expect(page.getByText('launch-tasks.csv · 1 valid · 1 with errors')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import 1 task', exact: true })).toBeDisabled();
  const screenshot = testInfo.outputPath('csv-column-mapping-preview.png');
  await page.screenshot({ path: screenshot, fullPage: true });
  await testInfo.attach('csv-import-preview', { path: screenshot, contentType: 'image/png' });
  await upload.setInputFiles(csv(example + rejected.replace('BLOCKED', 'TODO')));
  await mapColumns();
  await page.getByRole('button', { name: 'Import 2 tasks' }).click();
  await expect(page.getByText('2 tasks imported.')).toBeVisible();
  await page.getByRole('link', { name: 'Open board' }).click();
  await expect(page.getByRole('link', { name: 'Review launch copy' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Schedule a review' })).toBeVisible();

});
