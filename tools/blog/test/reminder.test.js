'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { dueSlot, isBlogPull, findMarker, markerBody, detailsFromPull, BOT_LOGIN } = require('../lib/reminder');
const { remind } = require('../remind');
const { loadConfig } = require('../lib/util');

const REPO = 'example/site';
const OPENED = '2026-12-21T13:03:21Z';
const after = (days, hours = 0) => new Date(Date.parse(OPENED) + (days * 24 + hours) * 3600 * 1000);
const pull = (over = {}) => ({
  number: 29, state: 'open', created_at: OPENED, html_url: `https://github.com/${REPO}/pull/29`,
  title: 'Blog: Freezer records, checked (issue 6, A)',
  body: 'x\n\n## Claim check (31 claims, 2 unsupported, after 1 revision pass)\n',
  base: { ref: 'main' }, head: { ref: 'blog/2026-12-21-freezer', repo: { full_name: REPO } },
  labels: [{ name: 'blog' }], ...over
});

// A stand-in for GitHub that keeps the comments between runs.
function fakeGitHub(pulls, comments = []) {
  const calls = [];
  let nextId = 100;
  const api = async (method, url, body) => {
    calls.push(`${method} ${url}`);
    if (method === 'GET' && url.includes('/pulls?')) return pulls;
    if (method === 'GET') return comments;
    if (method === 'POST') {
      const c = { id: nextId++, user: { login: BOT_LOGIN }, body: body.body };
      comments.push(c);
      return c;
    }
    const i = comments.findIndex(c => url.endsWith(`/comments/${c.id}`));
    if (method === 'DELETE') { comments.splice(i, 1); return null; }
    comments[i].body = body.body;
    return comments[i];
  };
  return { api, calls, comments };
}
const run = (gh, now, sendMail) => remind({ api: gh.api, repo: REPO, now, cfg: loadConfig(), sendMail });

test('nothing before 2 days, one at 2, none on day 3, one on day 4', async () => {
  const gh = fakeGitHub([pull()]);
  const mails = [];
  const send = async o => { mails.push(o.reminderDays); };
  for (const now of [after(0, 1), after(1, 23), after(2), after(3), after(4)]) await run(gh, now, send);
  assert.deepEqual(mails, [2, 4]);
  assert.equal(gh.comments.length, 1, 'one comment, updated in place');
});

test('a repeated run on the same day sends nothing more', async () => {
  const gh = fakeGitHub([pull()]);
  let n = 0;
  await run(gh, after(2, 1), async () => { n++; });
  await run(gh, after(2, 9), async () => { n++; });
  assert.equal(n, 1);
});

test('a late run sends one reminder, not one for each missed slot', () => {
  assert.equal(dueSlot(OPENED, after(7), 1), 3);
  assert.equal(dueSlot(OPENED, after(7, 5), 3), 0);
});

test('nothing once merged or closed', async () => {
  let n = 0;
  await run(fakeGitHub([pull({ state: 'closed' })]), after(6), async () => { n++; });
  assert.equal(n, 0);
});

test('forks, other branches, other bases and unlabelled pull requests are ignored', () => {
  assert.ok(isBlogPull(pull(), REPO));
  assert.ok(!isBlogPull(pull({ head: { ref: 'blog/x', repo: { full_name: 'stranger/site' } } }), REPO));
  assert.ok(!isBlogPull(pull({ head: { ref: 'blog/x', repo: null } }), REPO));
  assert.ok(!isBlogPull(pull({ head: { ref: 'feat/blog/x', repo: { full_name: REPO } } }), REPO));
  assert.ok(!isBlogPull(pull({ base: { ref: 'dev' } }), REPO));
  assert.ok(!isBlogPull(pull({ labels: [] }), REPO));
});

test('a marker written by anyone else is not trusted', () => {
  const body = markerBody(99, 198);
  assert.equal(findMarker([{ id: 1, user: { login: 'stranger' }, body }]), null);
  assert.equal(findMarker([{ id: 2, user: { login: BOT_LOGIN }, body }]).slot, 99);
});

test('a failed email fails the run and is tried again next time', async () => {
  const gh = fakeGitHub([pull()]);
  const broken = async () => { throw new Error('mail down'); };
  await assert.rejects(run(gh, after(2), broken), /mail down/);
  assert.equal(gh.comments.length, 0);
  let n = 0;
  await run(gh, after(2, 1), async () => { n++; });
  assert.equal(n, 1);
  await assert.rejects(run(gh, after(4), broken), /mail down/);
  assert.equal(findMarker(gh.comments).slot, 1);
});

test('only reads and comment writes are made', async () => {
  const gh = fakeGitHub([pull()]);
  await run(gh, after(2), async () => {});
  await run(gh, after(4), async () => {});
  for (const c of gh.calls) assert.match(c, /^GET |^POST .*\/issues\/29\/comments$|^PATCH .*\/issues\/comments\/\d+$/);
});

test('issue, title and claim count are read from the pull request', () => {
  assert.deepEqual(detailsFromPull(pull()), { title: 'Freezer records, checked', issue: '6', unsupported: 2 });
  assert.equal(detailsFromPull(pull({ body: null })).unsupported, undefined);
});
