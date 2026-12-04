/* eslint-disable no-undef */
// Slice 2's entry points: which runs index.js paces, the start check before a paced run's config load, the
// paced dry run's note, and where a run's check run goes. index.js runs on the fake robot with the real Settings,
// on nock, under fake timers that start at a whole second; nextTick and setImmediate stay real, and nock answers
// through Node's own timers module, which fake timers leave real as well.
const nock = require('nock')
const { fakeGitHub, quota, rateLimitAnswer, nowSeconds, until, settle } = require('./helpers/github')
const { createRobot, adminRepo, managedRepos, pullRequest, deliveries, repoRequests, LABELS } = require('./helpers/robot')

const START = new Date('2026-12-01T10:00:00Z')
const SETTINGS = '/repos/o/admin/contents/.github%2Fsettings.yml'
const SUBORG = `suborgrepos:\n  - r1\n${LABELS}`

describe('slice 2: paced entry points and check-run placement', () => {
  let gh
  let r

  beforeAll(() => nock.disableNetConnect())
  afterAll(() => nock.enableNetConnect())
  beforeEach(() => {
    jest.useFakeTimers({ now: START, doNotFake: ['nextTick', 'setImmediate'] })
    gh = fakeGitHub()
    r = createRobot(gh)
    adminRepo(gh, { suborgs: { 'a.yml': SUBORG }, repoFiles: { 'r1.yml': LABELS } })
    managedRepos(gh, ['r1', 'r2'])
  })
  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
    nock.cleanAll()
  })

  // Watches a promise without awaiting it
  const watch = promise => {
    const watched = { ready: false }
    promise.then(() => { watched.ready = true }, error => { watched.error = error })
    return watched
  }
  const reconciled = () => r.lines('info').some(line => line.startsWith('RECONCILE_DONE'))
  // The guard logs QUOTA_PAUSE in the turn in which it starts the fake timer the run waits on: a test that moves
  // the clock waits for that line first, so that the timer exists when the clock moves
  const paused = () => r.lines('info').some(line => line.startsWith('QUOTA_PAUSE'))
  const deliver = delivery => {
    r.load()
    const handled = watch(r.receive(delivery))
    return () => handled.ready
  }

  // Each entry point: a name, and start(), which starts its run and returns whether the run has ended
  const CRON_TICK = ['the CRON tick', () => {
    r.load({ cron: '0 * * * *' })
    r.scheduled[0].task()
    return reconciled
  }]
  const FULL_SYNC = ['a full-sync.js run', () => {
    r.runFullSync()
    return () => r.lines('info').includes('Full sync completed successfully.')
  }]
  const SETTINGS_PUSH = ['a settings.yml push', () => deliver(deliveries.push(['.github/settings.yml']))]
  const ORG_RULESET = ['an org-level repository_ruleset event', () => deliver(deliveries.orgRuleset())]
  const SETTINGS_DRY_RUN = ['the dry run of a PR that changes settings.yml', () => {
    pullRequest(gh, ['.github/settings.yml'])
    return deliver(deliveries.checkRunCreated())
  }]
  const REPO_EDITED = ['a repository.edited sync', () => deliver(deliveries.repositoryEdited('r1'))]
  const REPO_FILE_PUSH = ['a repo-file push', () => deliver(deliveries.push(['.github/repos/r1.yml']))]
  const SUBORG_DRY_RUN = ['the dry run of a PR that changes only a suborg file', () => {
    pullRequest(gh, ['.github/suborgs/a.yml'])
    return deliver(deliveries.checkRunCreated())
  }]

  // Every answer and /rate_limit report 4,999 with a reset 60 s ahead; after the reset, 14,000 in a new window
  function belowTheFloorUntil (reset) {
    gh.rateLimit(() => nowSeconds() < reset ? quota(4999, reset) : quota(14000, reset + 3600))
    gh.on('GET', '/rate_limit', () => nowSeconds() < reset ? rateLimitAnswer(4999, reset) : rateLimitAnswer(14000, reset + 3600))
  }

  describe('the start check', () => {
    it('P-B-17: a paced run asks GET /rate_limit once, before its first config read, and with 9,000 left on every answer asks nothing more', async () => {
      gh.rateLimit(() => quota(9000, nowSeconds() + 3600))
      gh.on('GET', '/rate_limit', () => rateLimitAnswer(9000, nowSeconds() + 3600))
      r.load()

      await r.receive(deliveries.push(['.github/settings.yml']))

      const paths = gh.calls.map(c => c.path)
      expect(paths.filter(path => path === '/rate_limit')).toHaveLength(1)
      expect(paths.indexOf('/rate_limit')).toBeLessThan(paths.indexOf(SETTINGS))
      expect(repoRequests(gh)).toHaveLength(4)
      expect(r.records.filter(record => record.msg.startsWith('QUOTA_'))).toEqual([
        expect.objectContaining({ level: 'info', id: 'delivery-1', msg: expect.stringMatching(/^QUOTA_GUARD floor=5000 remaining=9000 reset=/) })
      ])
    })

    it('P-B-20: when the start check\'s /rate_limit answers 4,000 with a reset 60 s ahead, the run reads no config before the reset', async () => {
      const reset = nowSeconds() + 60
      gh.on('GET', '/rate_limit', () => nowSeconds() < reset ? rateLimitAnswer(4000, reset) : rateLimitAnswer(14000, reset + 3600))
      const ended = deliver(deliveries.orgRuleset())

      expect(await until(paused)).toBe(true)
      await settle(gh)
      expect(gh.calls.filter(c => c.path.startsWith('/repos/o/admin/contents/'))).toEqual([])
      expect(gh.calls.filter(c => c.path === '/rate_limit')).toHaveLength(1)

      jest.advanceTimersByTime(65000)
      expect(await until(ended)).toBe(true)
      expect(gh.counts()[`GET ${SETTINGS}`]).toBe(1)
      expect(repoRequests(gh)).toHaveLength(4)
    })
  })

  describe('which runs are paced', () => {
    it.each([CRON_TICK, FULL_SYNC, SETTINGS_PUSH, ORG_RULESET, SETTINGS_DRY_RUN])('P-B-25: %s sends no repo request before the reset, and its first once /rate_limit answers 14,000 after it', async (name, start) => {
      const reset = nowSeconds() + 60
      belowTheFloorUntil(reset)

      const ended = start()
      expect(await until(paused)).toBe(true)
      await settle(gh)
      expect(repoRequests(gh)).toEqual([])

      jest.advanceTimersByTime(65000)
      expect(await until(() => repoRequests(gh).length > 0)).toBe(true)
      expect(await until(ended)).toBe(true)
    })

    it.each([REPO_EDITED, REPO_FILE_PUSH, SUBORG_DRY_RUN])('P-B-26: %s sends its first repo request at once with the same readings, and asks no /rate_limit', async (name, start) => {
      belowTheFloorUntil(nowSeconds() + 60)

      const ended = start()

      expect(await until(() => repoRequests(gh).length > 0)).toBe(true)
      expect(await until(ended)).toBe(true)
      expect(gh.calls.filter(c => c.path === '/rate_limit')).toEqual([])
    })
  })

  it('P-B-27: before its first repo request, a paced PR dry run\'s check run says that the run is paced to keep quota for webhooks and can take several hours', async () => {
    const ended = SETTINGS_DRY_RUN[1]()
    expect(await until(ended)).toBe(true)

    const firstRepoRequest = gh.calls.indexOf(repoRequests(gh)[0])
    const summaries = gh.calls.slice(0, firstRepoRequest)
      .filter(c => c.method === 'PATCH' && c.path === '/repos/o/admin/check-runs/7')
      .map(c => c.body.output.summary)
    expect(summaries.filter(summary => /paced to keep quota for webhooks/.test(summary) && /several hours/.test(summary))).toHaveLength(1)
  })

  it('P-B-27: when the paced note cannot be written, the dry run still runs and completes its check run', async () => {
    pullRequest(gh, ['.github/settings.yml'])
    let patches = 0
    gh.on('PATCH', '/repos/o/admin/check-runs/7', () => ++patches === 2 ? [500, { message: 'Server Error' }] : [200, { id: 7 }])
    r.load()

    const handled = watch(r.receive(deliveries.checkRunCreated()))

    expect(await until(() => handled.ready || handled.error !== undefined)).toBe(true)
    expect(handled.error).toBeUndefined()
    expect(repoRequests(gh)).toHaveLength(4)
    expect(gh.calls.filter(c => c.method === 'PATCH').map(c => c.body.status)).toEqual(['in_progress', undefined, 'completed'])
  })

  describe('where the check run goes', () => {
    const checkRunPosts = () => gh.calls.filter(c => c.method === 'POST' && c.path === '/repos/o/admin/check-runs')

    it.each([CRON_TICK, FULL_SYNC, ORG_RULESET])('P-B-28: %s posts no check run and lists no commits', async (name, start) => {
      const ended = start()

      expect(await until(ended)).toBe(true)
      await settle(gh)
      expect(repoRequests(gh)).toHaveLength(4)
      expect(checkRunPosts()).toEqual([])
      expect(gh.counts()['GET /repos/o/admin/commits']).toBeUndefined()
    })

    it.each([
      ['a settings.yml push', ['.github/settings.yml']],
      ['a repo-file push', ['.github/repos/r1.yml']]
    ])('P-B-29: %s posts its check run on the pushed commit and lists no commits', async (name, files) => {
      r.load()

      await r.receive(deliveries.push(files, 'sha1'))

      expect(checkRunPosts().map(c => c.body.head_sha)).toEqual(['sha1'])
      expect(gh.counts()['GET /repos/o/admin/commits']).toBeUndefined()
    })

    it('P-B-30: a repository.edited sync lists commits and posts its check run on the newest one, as today', async () => {
      r.load()

      await r.receive(deliveries.repositoryEdited('r1'))

      expect(gh.counts()['GET /repos/o/admin/commits']).toBe(1)
      expect(checkRunPosts().map(c => c.body.head_sha)).toEqual(['newest'])
    })
  })
})
