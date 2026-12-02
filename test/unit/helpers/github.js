// Test seam for plugin and whole-run tests: Probot's own ProbotOctokit, with
// throttling and retries turned off, on nock. Nock intercepts the client's
// fetch, so a test lists the requests it expects and fails on any other.
const nock = require('nock')
const { ProbotOctokit } = require('probot')

const API = 'https://api.github.com'

function createOctokit (options = {}) {
  return new ProbotOctokit({
    auth: { token: 'test-token' },
    baseUrl: API,
    throttle: { enabled: false },
    retry: { enabled: false },
    log: { debug () {}, info () {}, warn () {}, error () {}, trace () {}, fatal () {}, child () { return this } },
    ...options
  })
}

// Every logical request the client makes, as { method, url, status }, in order.
function recordRequests (octokit) {
  const requests = []
  octokit.hook.after('request', (response, options) => {
    requests.push({ method: options.method, url: options.url, status: response.status })
  })
  octokit.hook.error('request', (error, options) => {
    requests.push({ method: options.method, url: options.url, status: error.status })
    throw error
  })
  return requests
}

function api () {
  return nock(API)
}

module.exports = { API, createOctokit, recordRequests, api }

// The x-ratelimit-* headers of one GitHub answer: `remaining` calls left in the window that resets at
// `reset` (epoch seconds). Without a `resource`, the answer carries no x-ratelimit-resource header.
function quota (remaining, reset, resource = 'core') {
  const headers = {
    'x-ratelimit-limit': '15000',
    'x-ratelimit-remaining': String(remaining),
    'x-ratelimit-used': String(15000 - remaining),
    'x-ratelimit-reset': String(reset)
  }
  if (resource) {
    headers['x-ratelimit-resource'] = resource
  }
  return headers
}

// Seconds since the epoch on the clock the code under test sees (a fake one under fake timers)
const nowSeconds = () => Math.floor(Date.now() / 1000)

// Milliseconds on the real clock. Tests install fake timers after this module loads, and they replace the global
// Date, not the function read here.
const realNow = Date.now

// The answer of GET /rate_limit: its body's core window, and the same numbers in its headers
function rateLimitAnswer (remaining, reset) {
  const core = { limit: 15000, used: 15000 - remaining, remaining, reset, resource: 'core' }
  return [200, { resources: { core }, rate: core }, quota(remaining, reset)]
}

// Lets the event loop turn until done() is true, for at most `ms` of real time, and says whether it is.
// Waits are real time, not a count of event-loop turns: nock answers through Node's own timers module, which
// fake timers leave real, so each answer takes a millisecond or more of real time, and a slow CI runner adds more.
async function until (done, ms = 4000) {
  const end = realNow() + ms
  while (!done() && realNow() < end) {
    await new Promise(resolve => setImmediate(resolve))
  }
  return done()
}

// Lets the event loop turn until the fake GitHub has had no new request for `quiet` ms of real time. A quiet
// event loop is no proof that a run waits on a fake timer: before a test moves the clock, it waits for the
// line the run logs when it starts that timer.
async function settle (gh, quiet = 100) {
  let seen = gh.calls.length
  let since = realNow()
  while (realNow() - since < quiet) {
    await new Promise(resolve => setImmediate(resolve))
    if (gh.calls.length !== seen) {
      seen = gh.calls.length
      since = realNow()
    }
  }
}

// A fake GitHub for whole-run tests. Routes answer by method and path; every
// request is recorded, and a request without a route answers 418 and shows in
// the counts, so a test that lists the requests it expects fails on any extra.
// Every answer carries x-ratelimit-* headers, as GitHub's do: by default 14,000
// calls left in a window that resets an hour after the answer. rateLimit()
// changes them for the answers that follow, and a route's own headers win.
// GET /rate_limit answers the window of those headers unless a test routes it.
function fakeGitHub () {
  const routes = []
  const calls = []
  const METHODS = ['get', 'put', 'post', 'patch', 'delete']
  let rateLimitHeaders = () => quota(14000, nowSeconds() + 3600)
  routes.push({
    method: 'GET',
    path: '/rate_limit',
    reply: call => {
      const headers = rateLimitHeaders ? rateLimitHeaders(call) : quota(14000, nowSeconds() + 3600)
      return rateLimitAnswer(Number(headers['x-ratelimit-remaining']), Number(headers['x-ratelimit-reset']))
    }
  })

  const handle = method => function (uri, body) {
    const [path, qs] = uri.split('?')
    const query = Object.fromEntries(new URLSearchParams(qs || ''))
    const call = { method, path, query, body }
    calls.push(call)
    const limits = rateLimitHeaders ? rateLimitHeaders(call) : {}
    const route = routes.find(r => r.method === method && (r.path instanceof RegExp ? r.path.test(path) : r.path === path))
    if (!route) {
      return [418, { message: `no route in the test for ${method} ${path}` }, { 'content-type': 'application/json', ...limits }]
    }
    const answer = typeof route.reply === 'function' ? route.reply(call) : route.reply
    const [status, payload, headers] = answer
    return [status, payload === undefined ? '' : payload, { 'content-type': 'application/json', ...limits, ...headers }]
  }

  const scope = nock(API).persist()
  for (const method of METHODS) {
    scope.intercept(/.*/, method.toUpperCase()).reply(handle(method.toUpperCase()))
  }

  return {
    calls,
    // on('GET', '/repos/o/r', [200, body, headers]) or on(..., call => [status, body, headers])
    // A route registered later answers before an earlier one for the same request, so a test can
    // set up the common case and then override one answer.
    on (method, path, reply) {
      routes.unshift({ method, path, reply })
      return this
    },
    // rateLimit(call => quota(4999, reset)) for the answers that follow; rateLimit(null) sends none
    rateLimit (headers) {
      rateLimitHeaders = headers
      return this
    },
    // { 'GET /repos/o/r': 1, ... } over every request made so far, query strings left out
    counts () {
      const counts = {}
      for (const { method, path } of calls) {
        counts[`${method} ${path}`] = (counts[`${method} ${path}`] || 0) + 1
      }
      return counts
    },
    writes () {
      return calls.filter(c => c.method !== 'GET')
    }
  }
}

// A Settings instance on a client, with the config files already loaded
// (as the existing archived-transport test does), ready for updateAll() or updateRepos().
// `run` is the run options index.js hands a run (slice 2: its quota guard).
function newSettings ({ config, nop = false, octokit, subOrgConfigs = {}, repoConfigs = {}, payload = {}, run, log }) {
  const Settings = require('../../../lib/settings')
  log = log || { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  const admin = { owner: 'o', repo: 'admin' }
  const context = { payload: { installation: { id: 1 }, ...payload }, octokit, log, repo: () => admin }
  const settings = new Settings(nop, context, admin, config, 'main', undefined, run)
  settings.subOrgConfigs = subOrgConfigs
  settings.repoConfigs = repoConfigs
  return { settings, log }
}

// GET /installation/repositories, one page
function installationRepos (gh, repos) {
  gh.on('GET', '/installation/repositories', [200, {
    total_count: repos.length,
    repositories: repos.map(({ name, archived = false }) => ({ name, archived, owner: { login: 'o' } }))
  }])
}

module.exports.fakeGitHub = fakeGitHub
module.exports.newSettings = newSettings
module.exports.installationRepos = installationRepos
module.exports.quota = quota
module.exports.nowSeconds = nowSeconds
module.exports.rateLimitAnswer = rateLimitAnswer
module.exports.until = until
module.exports.settle = settle
