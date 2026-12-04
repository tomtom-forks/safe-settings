/* eslint-disable no-undef */
// Test seam for entry-point tests: a fake Probot robot for index.js, with the real Settings.
//
// load() requires index.js in a fresh module registry, because index.js keeps the deployment config and
// Settings.fileCache keeps config files across runs; runFullSync() loads full-sync.js the same way, with
// createProbot() returning the robot and process.exit stubbed. The robot records the handlers index.js
// registers, and robot.auth() and each delivery's context hand out Probot's own client on nock
// (helpers/github.js). The fake GitHub answers the info() call index.js makes when it loads, and the
// installation lookup of syncInstallation().
const util = require('util')
const probot = require('probot')
const { createOctokit } = require('./github')

const OWNER = 'o'
const INSTALLATION = { id: 1, account: { login: OWNER } }

// A pino-like logger that records each line as { ...bindings, level, msg }; a child shares the records
function recordingLog (records, bindings = {}) {
  const log = {}
  for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'fatal']) {
    log[level] = (...args) => {
      const [first, ...rest] = args
      const msg = typeof first === 'string' ? util.format(...args) : util.format(...rest)
      records.push({ ...bindings, level, msg })
    }
  }
  log.child = more => recordingLog(records, { ...bindings, ...more })
  return log
}

function createRobot (gh, { installations = [INSTALLATION] } = {}) {
  const records = []
  const handlers = []
  const scheduled = []
  const robot = {
    log: recordingLog(records),
    on (events, handler) {
      for (const event of [].concat(events)) {
        handlers.push({ event, handler })
      }
    },
    // Without an installation id an app client, with one an installation client: both Probot's own client on nock
    async auth () {
      return createOctokit()
    }
  }
  gh.on('GET', '/app/installations', [200, installations])
  gh.on('GET', '/app', [200, { slug: 'safe-settings' }])

  return {
    robot,
    records,
    // The callbacks index.js scheduled with node-cron, as { expression, task }
    scheduled,
    // The messages logged at `level`, in order
    lines (level) {
      return records.filter(r => r.level === level).map(r => r.msg)
    },
    // index.js on this robot, in a fresh module registry. With `cron`, CRON is set while index.js loads
    // and node-cron is mocked, so the callbacks it schedules land in `scheduled`; without it, CRON is unset.
    load ({ cron } = {}) {
      let app
      const before = process.env.CRON
      try {
        if (cron) {
          process.env.CRON = cron
        } else {
          delete process.env.CRON
        }
        jest.isolateModules(() => {
          if (cron) {
            jest.doMock('node-cron', () => ({ schedule: (expression, task) => scheduled.push({ expression, task }) }))
          }
          app = require('../../../index')(robot, {})
        })
      } finally {
        jest.dontMock('node-cron')
        if (before === undefined) {
          delete process.env.CRON
        } else {
          process.env.CRON = before
        }
      }
      return app
    },
    // node full-sync.js, with createProbot() returning this robot. Returns the process.exit mock.
    runFullSync () {
      const exit = jest.spyOn(process, 'exit').mockImplementation(() => {})
      const before = process.env.CRON
      delete process.env.CRON
      try {
        jest.isolateModules(() => {
          jest.doMock('probot', () => ({ ...probot, createProbot: () => robot }))
          require('../../../full-sync')
        })
      } finally {
        jest.dontMock('probot')
        if (before !== undefined) {
          process.env.CRON = before
        }
      }
      return exit
    },
    // One webhook delivery, as Probot hands it out: a fresh client and a child logger with the delivery id,
    // to every handler of `name` and of `name.action`. Resolves when the handlers have.
    receive ([name, payload], id = 'delivery-1') {
      const context = new probot.Context({ id, name, payload }, createOctokit(), robot.log.child({ name: 'event', id }))
      const matching = handlers.filter(h => h.event === name || h.event === `${name}.${payload.action}`)
      return Promise.all(matching.map(h => h.handler(context)))
    }
  }
}

// A YAML file as GET contents answers it
function yamlFile (path, text) {
  const sha = Buffer.from(path).toString('hex').slice(0, 12)
  const body = { type: 'file', name: path.split('/').pop(), path, sha, encoding: 'base64', content: Buffer.from(text).toString('base64') }
  return [200, body, { etag: `"${sha}"` }]
}

const contents = path => `/repos/${OWNER}/admin/contents/${encodeURIComponent(path)}`

// settings.yml of most tests: one label, which every repo of managedRepos() already has
const LABELS = 'labels:\n  - name: bug\n    color: ff0000\n'

// The admin repo, on any branch: settings.yml, the suborg files (none: the directory answers 404) and the repo
// files under .github/repos, read through the git tree as Settings does. Also the newest commit and the check-run
// POST of a run that is not a dry run.
function adminRepo (gh, { settings = LABELS, suborgs = {}, repoFiles = {} } = {}) {
  gh.on('GET', contents('.github/settings.yml'), yamlFile('.github/settings.yml', settings))
  const dir = [{ name: 'settings.yml', path: '.github/settings.yml', type: 'file', sha: 'settings' }]
  if (Object.keys(repoFiles).length > 0) {
    dir.push({ name: 'repos', path: '.github/repos', type: 'dir', sha: 'reposdir' })
    gh.on('GET', `/repos/${OWNER}/admin/git/trees/reposdir`, [200, {
      sha: 'reposdir',
      truncated: false,
      tree: Object.keys(repoFiles).map(name => ({ path: name, type: 'blob' }))
    }])
    for (const [name, text] of Object.entries(repoFiles)) {
      gh.on('GET', contents(`.github/repos/${name}`), yamlFile(`.github/repos/${name}`, text))
    }
  }
  gh.on('GET', contents('.github'), [200, dir])
  if (Object.keys(suborgs).length > 0) {
    gh.on('GET', contents('.github/suborgs'), [200, Object.keys(suborgs).map(name => ({ name, path: `.github/suborgs/${name}`, type: 'file' }))])
    for (const [name, text] of Object.entries(suborgs)) {
      gh.on('GET', contents(`.github/suborgs/${name}`), yamlFile(`.github/suborgs/${name}`, text))
    }
  } else {
    gh.on('GET', contents('.github/suborgs'), [404, { message: 'Not Found' }])
  }
  gh.on('GET', `/repos/${OWNER}/admin/commits`, [200, [{ sha: 'newest' }]])
  gh.on('POST', `/repos/${OWNER}/admin/check-runs`, [201, { id: 99 }])
}

// Repos the installation lists, each one already as settings.yml of adminRepo() wants it
function managedRepos (gh, names) {
  gh.on('GET', '/installation/repositories', [200, {
    total_count: names.length,
    repositories: names.map(name => ({ name, archived: false, owner: { login: OWNER } }))
  }])
  for (const name of names) {
    gh.on('GET', `/repos/${OWNER}/${name}`, [200, { name, owner: { login: OWNER }, default_branch: 'main', archived: false }])
    gh.on('GET', `/repos/${OWNER}/${name}/labels`, [200, [{ name: 'bug', color: 'ff0000' }]])
  }
}

// The requests of a run to managed repos, that is to any repo but admin
const repoRequests = gh => gh.calls.filter(c => c.path.startsWith(`/repos/${OWNER}/`) && !c.path.startsWith(`/repos/${OWNER}/admin/`))

const repository = name => ({ name, owner: { login: OWNER }, default_branch: 'main' })
const human = { type: 'User', login: 'someone' }
const installation = { id: INSTALLATION.id }

// Deliveries as [name, payload], for receive()
const deliveries = {
  repositoryEdited: (name = 'r1') => ['repository', { action: 'edited', changes: {}, repository: repository(name), sender: human, installation }],
  // A push to the admin repo's default branch whose one commit changes `files`
  push: (files, after = 'pushed-sha') => ['push', {
    ref: 'refs/heads/main',
    after,
    commits: [{ added: [], modified: files, removed: [] }],
    repository: repository('admin'),
    sender: human,
    installation
  }],
  orgRuleset: () => ['repository_ruleset', {
    action: 'edited',
    repository_ruleset: { id: 3, name: 'org ruleset', source_type: 'Organization' },
    organization: { login: OWNER },
    sender: human,
    installation
  }],
  // The check run Safe-Settings created on the head commit of PR #5 (branch `feature`)
  checkRunCreated: () => ['check_run', {
    action: 'created',
    check_run: {
      id: 7,
      name: 'Safe-setting validator',
      status: 'queued',
      head_sha: 'pr-sha',
      check_suite: { pull_requests: [{ number: 5, head: { ref: 'feature', sha: 'pr-sha' } }] }
    },
    repository: repository('admin'),
    sender: { type: 'Bot', login: 'safe-settings[bot]' },
    installation
  }]
}

// The answers a PR dry run needs besides the config: the PR's files, the check-run updates and the PR comment
function pullRequest (gh, files) {
  gh.on('GET', `/repos/${OWNER}/admin/pulls/5/files`, [200, files.map(filename => ({ filename }))])
  gh.on('PATCH', `/repos/${OWNER}/admin/check-runs/7`, [200, { id: 7 }])
  gh.on('POST', `/repos/${OWNER}/admin/issues/5/comments`, [201, { id: 1 }])
}

module.exports = { createRobot, adminRepo, managedRepos, pullRequest, deliveries, repoRequests, yamlFile, LABELS, OWNER }
