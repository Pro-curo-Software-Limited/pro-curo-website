'use strict';
// When to remind Mark about a blog pull request that is still open. Pure
// functions, no network, so the dates can be tested.
//
// Reminders fall in numbered slots counted from when the pull request was
// opened: slot 1 at 2 full days, slot 2 at 4, and so on. The last slot used is
// kept in one bot comment on the pull request. A late run uses the current slot
// once, and a repeated run finds the slot already used.

const DAY_MS = 24 * 60 * 60 * 1000;
const INTERVAL_DAYS = 2;
const LABEL = 'blog';
const BRANCH_PREFIX = 'blog/';
const MARKER_RE = /<!-- blog-approval-reminder slot=(\d+) -->/;
// The repository is public, so anyone can write a comment that looks like the
// marker. Only the workflow's own account is trusted.
const BOT_LOGIN = 'github-actions[bot]';

function daysOpen(createdAt, now) {
  return Math.floor((now.getTime() - new Date(createdAt).getTime()) / DAY_MS);
}

function slotFor(createdAt, now) {
  return Math.max(0, Math.floor(daysOpen(createdAt, now) / INTERVAL_DAYS));
}

// The slot to send now, or 0 for nothing to send.
function dueSlot(createdAt, now, lastSlot) {
  const slot = slotFor(createdAt, now);
  return slot > (lastSlot || 0) ? slot : 0;
}

// An open pull request to main, from a blog/ branch of this repository (not a
// fork), carrying the blog label.
function isBlogPull(pr, repo) {
  return pr.state === 'open'
    && pr.base.ref === 'main'
    && Boolean(pr.head.repo) && pr.head.repo.full_name === repo
    && pr.head.ref.startsWith(BRANCH_PREFIX)
    && (pr.labels || []).some(l => l.name === LABEL);
}

function findMarker(comments) {
  for (const c of comments) {
    const m = c.user && c.user.login === BOT_LOGIN && MARKER_RE.exec(c.body || '');
    if (m) return { id: c.id, body: c.body, slot: Number(m[1]) };
  }
  return null;
}

function markerBody(slot, days) {
  return `<!-- blog-approval-reminder slot=${slot} -->\nThis article is waiting for approval. Last reminder emailed when the pull request had been open for ${days} days.`;
}

// Issue number, article title and unsupported claim count, read back from the
// title and body that run.js and prbody.js write.
function detailsFromPull(pr) {
  const t = /^Blog: (.*) \(issue (\d+), [A-E]\)$/.exec(pr.title || '');
  const u = /^## Claim check \(\d+ claims, (\d+) unsupported/m.exec(pr.body || '');
  return {
    title: t ? t[1] : pr.title,
    issue: t ? t[2] : `(pull request ${pr.number})`,
    unsupported: u ? Number(u[1]) : undefined
  };
}

module.exports = {
  INTERVAL_DAYS, BOT_LOGIN, daysOpen, slotFor, dueSlot, isBlogPull, findMarker, markerBody, detailsFromPull
};
