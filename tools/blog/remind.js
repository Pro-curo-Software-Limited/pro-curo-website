#!/usr/bin/env node
'use strict';
/*
 * Emails Mark a reminder for each blog pull request still waiting for approval
 * (CW053). Run daily by .github/workflows/blog-approval-reminder.yml.
 *
 * Environment: GH_TOKEN, GITHUB_REPOSITORY, and the mail settings described in
 * notify.js. It reads pull requests and writes one marker comment on each. It
 * never changes the state of a pull request.
 */

const { loadConfig, log } = require('./lib/util');
const { sendApproval } = require('./notify');
const { daysOpen, dueSlot, isBlogPull, findMarker, markerBody, detailsFromPull } = require('./lib/reminder');

function githubApi(token) {
  return async (method, url, body) => {
    const res = await fetch(`https://api.github.com${url}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'procuro-blog-editor'
      },
      body: body ? JSON.stringify(body) : undefined
    });
    if (!res.ok) throw new Error(`GitHub ${method} ${url}: HTTP ${res.status}`);
    return res.status === 204 ? null : res.json();
  };
}

async function listAll(api, url) {
  const all = [];
  for (let page = 1; ; page++) {
    const batch = await api('GET', `${url}${url.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    all.push(...batch);
    if (batch.length < 100) return all;
  }
}

async function remindOne({ api, repo, pr, now, cfg, sendMail }) {
  const marker = findMarker(await listAll(api, `/repos/${repo}/issues/${pr.number}/comments`));
  const slot = dueSlot(pr.created_at, now, marker ? marker.slot : 0);
  if (!slot) return false;
  const days = daysOpen(pr.created_at, now);

  // The slot is recorded before the email goes, so that a repeated run cannot
  // send the same reminder twice. If the email then fails, the record is put
  // back so that the next run tries again.
  const body = markerBody(slot, days);
  const saved = marker
    ? await api('PATCH', `/repos/${repo}/issues/comments/${marker.id}`, { body })
    : await api('POST', `/repos/${repo}/issues/${pr.number}/comments`, { body });
  try {
    await sendMail({ ...detailsFromPull(pr), prUrl: pr.html_url, reminderDays: days }, cfg);
  } catch (err) {
    if (marker) await api('PATCH', `/repos/${repo}/issues/comments/${marker.id}`, { body: marker.body });
    else await api('DELETE', `/repos/${repo}/issues/comments/${saved.id}`);
    throw err;
  }
  return true;
}

async function remind({ api, repo, now = new Date(), cfg = loadConfig(), sendMail = sendApproval }) {
  const pulls = (await listAll(api, `/repos/${repo}/pulls?state=open&base=main`)).filter(pr => isBlogPull(pr, repo));
  const sent = [];
  const failed = [];
  for (const pr of pulls) {
    try {
      if (await remindOne({ api, repo, pr, now, cfg, sendMail })) sent.push(pr.number);
    } catch (err) {
      failed.push(`#${pr.number}: ${err.message}`);
    }
  }
  log(`Open blog pull requests: ${pulls.length}. Reminders sent: ${sent.length ? sent.map(n => `#${n}`).join(', ') : 'none'}.`);
  if (failed.length) throw new Error(failed.join('; '));
  return sent;
}

if (require.main === module) {
  const { GH_TOKEN, GITHUB_REPOSITORY } = process.env;
  Promise.resolve().then(() => {
    if (!GH_TOKEN || !GITHUB_REPOSITORY) throw new Error('GH_TOKEN and GITHUB_REPOSITORY are required');
    return remind({ api: githubApi(GH_TOKEN), repo: GITHUB_REPOSITORY });
  }).catch(err => {
    // eslint-disable-next-line no-console
    console.error('[blog] remind failed:', err.message);
    process.exit(1);
  });
}

module.exports = { remind };
