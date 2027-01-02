'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { approvalMessage, failureText, requireDelivered, sendApproval, mdToHtml } = require('../notify');
const { lintText } = require('../lib/lint');
const { loadConfig, TOOL_ROOT, REPO_ROOT } = require('../lib/util');

const cfg = loadConfig();
const PR_URL = 'https://github.com/example/site/pull/29';
const base = { prUrl: PR_URL, issue: 6, title: 'Freezer records', unsupported: 0, reviewRequested: true };
const clean = m => assert.deepEqual(lintText(`${m.subject}\n${m.text}`, { bannedNames: [] }), []);

// Runs the real command with only the given mail settings.
function notify(args, env = {}) {
  const full = { ...process.env, ...env };
  for (const k of ['ACS_EMAIL_CONNECTION_STRING', 'BLOG_MAIL_FROM', 'BLOG_ALERT_TO', 'BLOG_NOTIFY_TO', 'BLOG_BANNED_NAMES']) {
    if (!(k in env)) delete full[k];
  }
  const r = spawnSync(process.execPath, ['notify.js', ...args], { cwd: TOOL_ROOT, env: full, encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}
const approvalArgs = ['approval', '--pr', '29', '--pr-url', PR_URL, '--issue', '6', '--title', 'Freezer records', '--unsupported', '0', '--review-requested', 'true'];

test('approval text: link first, title, claims, and what merge and close do', () => {
  const m = approvalMessage(base, cfg);
  assert.equal(m.subject, 'Approval needed: Sample Matters issue 6');
  assert.ok(m.text.split('\n')[0].includes(PR_URL));
  assert.match(m.text, /Article: Freezer records/);
  assert.match(m.text, /no unsupported claims/);
  assert.match(m.text, /publishes the article and emails the social pack/);
  assert.match(m.text, /close the pull request\. That publishes nothing/);
  assert.doesNotMatch(m.text, /did not confirm/);
  clean(m);
});

test('unsupported claims are counted, and an unknown count is not shown as zero', () => {
  assert.match(approvalMessage({ ...base, unsupported: 1 }, cfg).text, /1 unsupported claim\. Check it/);
  assert.match(approvalMessage({ ...base, unsupported: 3 }, cfg).text, /3 unsupported claims\. Check them/);
  assert.match(approvalMessage({ ...base, unsupported: undefined }, cfg).text, /see the table/);
});

test('a failed review request adds one line', () => {
  const m = approvalMessage({ ...base, reviewRequested: false }, cfg);
  assert.match(m.text, /did not confirm the review request/);
  clean(m);
});

test('reminder text has its own subject and says how long it has waited', () => {
  const m = approvalMessage({ ...base, reminderDays: 4 }, cfg);
  assert.equal(m.subject, 'Reminder: Sample Matters issue 6 is still waiting for approval');
  assert.match(m.text, /for 4 days/);
  clean(m);
});

test('a title with quotes, $ and backticks stays plain text', () => {
  const title = 'The "cold" chain: $(whoami) `id` & <b>more</b>';
  const m = approvalMessage({ ...base, title }, cfg);
  assert.ok(m.text.includes(title));
  assert.ok(!mdToHtml(m.text).includes('<b>more'));
});

test('approval fails without BLOG_ALERT_TO and never uses BLOG_NOTIFY_TO', () => {
  const r = notify(approvalArgs, { BLOG_NOTIFY_TO: 'list@example.com' });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /BLOG_ALERT_TO is not set/);
  assert.doesNotMatch(r.out, /list@example\.com/);
});

test('approval fails when mail is not configured', () => {
  const r = notify(approvalArgs, { BLOG_ALERT_TO: 'alert@example.com', BLOG_NOTIFY_TO: 'list@example.com' });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /mail not configured/);
  assert.doesNotMatch(r.out, /list@example\.com/);
});

test('approval fails unless Azure reports Succeeded', async () => {
  assert.throws(() => requireDelivered({ sent: true, status: 'Failed' }), /Failed/);
  assert.throws(() => requireDelivered({ sent: false, reason: 'no recipients' }), /no recipients/);
  const before = process.env.BLOG_ALERT_TO;
  process.env.BLOG_ALERT_TO = 'alert@example.com';
  try {
    const seen = [];
    await sendApproval(base, cfg, async m => { seen.push(m); return { sent: true, status: 'Succeeded' }; });
    assert.deepEqual(seen[0].to, [{ address: 'alert@example.com' }]);
    await assert.rejects(sendApproval(base, cfg, async () => ({ sent: true, status: 'Canceled' })), /Canceled/);
  } finally {
    if (before === undefined) delete process.env.BLOG_ALERT_TO; else process.env.BLOG_ALERT_TO = before;
  }
});

test('published, skip and failure keep their recipients and still exit 0 without mail', () => {
  const both = { BLOG_ALERT_TO: 'alert@example.com', BLOG_NOTIFY_TO: 'list@example.com' };
  const listOnly = { BLOG_NOTIFY_TO: 'list@example.com' };
  const slug = fs.readdirSync(path.join(REPO_ROOT, 'content', 'social-packs')).find(f => f.endsWith('.md')).replace(/\.md$/, '');
  const cases = [
    [['published', '--slug', slug, '--pr', '1'], both, 'list@example.com'],
    [['skip', '--reason', 'quiet'], both, 'alert@example.com'],
    [['failure', '--step', 'x', '--error', 'y'], both, 'alert@example.com'],
    [['skip', '--reason', 'quiet'], listOnly, 'list@example.com'],
    [['failure', '--step', 'x', '--error', 'y', '--pr-url', ''], listOnly, 'list@example.com']
  ];
  for (const [args, env, want] of cases) {
    const r = notify(args, env);
    assert.equal(r.code, 0, r.out);
    assert.ok(r.out.includes(` to ${want}.`), `${args[0]}: ${r.out}`);
  }
});

test('the failure notice says whether a pull request exists', () => {
  assert.match(failureText({}, cfg), /No pull request was opened/);
  const t = failureText({ 'pr-url': PR_URL }, cfg);
  assert.ok(t.includes(PR_URL));
  assert.doesNotMatch(t, /No pull request was opened/);
});

test('no workflow merges, approves or closes a pull request', () => {
  const dir = path.join(REPO_ROOT, '.github', 'workflows');
  for (const f of fs.readdirSync(dir)) {
    const code = fs.readFileSync(path.join(dir, f), 'utf8').split(/\r?\n/).filter(l => !/^\s*#/.test(l)).join('\n');
    assert.doesNotMatch(code, /gh pr (merge|close|review)|--approve|\/merge\b|enablePullRequestAutoMerge/, f);
  }
  const remind = fs.readFileSync(path.join(TOOL_ROOT, 'remind.js'), 'utf8');
  assert.doesNotMatch(remind, /\/merge|\/reviews|state: ?'closed'/);
});
