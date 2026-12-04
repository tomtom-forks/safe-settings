/* eslint-disable no-undef */
// The quota guard of a paced run (slice 2): its decisions and readings on a client on nock, and its pause in
// a Settings run's repo loop. Fake timers start at a whole second, with nextTick and setImmediate left real. nock
// answers through Node's own timers module, which fake timers leave real as well.
const nock = require('nock')
const { createOctokit, fakeGitHub, newSettings, installationRepos, quota, rateLimitAnswer, nowSeconds, until, settle } = require('../helpers/github')

// Required in each test, so that each test fails on its own while lib/quotaGuard.js does not exist
const newGuard = (...args) => new (require('../../../lib/quotaGuard'))(...args)

const START = new Date('2026-12-01T10:00:00Z')
const iso = seconds => new Date(seconds * 1000).toISOString()

describe('slice 2: the quota guard', () => {
  let gh
  let octokit
  let log

  beforeAll(() => nock.disableNetConnect())
  afterAll(() => nock.enableNetConnect())
  beforeEach(() => {
    jest.useFakeTimers({ now: START, doNotFake: ['nextTick', 'setImmediate'] })
    gh = fakeGitHub()
    octokit = createOctokit()
    log = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  })
  afterEach(() => {
    delete process.env.SS_REPO_CONCURRENCY
    jest.useRealTimers()
    nock.cleanAll()
  })

  const lines = level => log[level].mock.calls.map(args => args[0])
  const quotaLines = () => lines('info').filter(line => line.startsWith('QUOTA_'))
  const rateLimitCalls = () => gh.calls.filter(c => c.path === '/rate_limit').length
  // The guard logs QUOTA_PAUSE, or QUOTA_UNKNOWN, in the turn in which it starts the fake timer it waits on. Before
  // a test moves the clock, it waits for the count-th such line, so that the timer exists when the clock moves.
  const parked = count => until(() => lines('info').filter(line => line.startsWith('QUOTA_PAUSE')).length + lines('warn').length >= count)
  // One request of the run, whose answer carries `headers`
  const answered = (path, headers) => {
    gh.on('GET', path, [200, {}, headers])
    return octokit.request(`GET ${path}`)
  }
  // Watches a promise without awaiting it
  const watch = promise => {
    const watched = { ready: false }
    promise.then(() => { watched.ready = true }, error => { watched.error = error })
    return watched
  }
  // GET /rate_limit answers these, one per request, in order
  const rateLimitAnswers = (...answers) => gh.on('GET', '/rate_limit', () => answers.shift())

  describe('P-B-17: room at or above the floor', () => {
    it('P-B-17: with a live core reading above the floor, waitForRoom() resolves at once and sends nothing', async () => {
      const guard = newGuard(octokit, { floor: 5000, log })
      await answered('/repos/o/r1', quota(9000, nowSeconds() + 3600))

      const room = watch(guard.waitForRoom())

      expect(await until(() => room.ready)).toBe(true)
      expect(gh.calls.map(c => c.path)).toEqual(['/repos/o/r1'])
    })

    it('P-B-17: a reading exactly at the floor is room', async () => {
      const guard = newGuard(octokit, { floor: 5000, log })
      await answered('/repos/o/r1', quota(5000, nowSeconds() + 3600))

      const room = watch(guard.waitForRoom())

      expect(await until(() => room.ready)).toBe(true)
      expect(rateLimitCalls()).toBe(0)
    })

    it('P-B-17: a floor of 0 never pauses: room at once, without a reading and without a request, also below any reading', async () => {
      const guard = newGuard(octokit, { floor: 0, log })

      const first = watch(guard.waitForRoom())
      expect(await until(() => first.ready)).toBe(true)
      expect(gh.calls).toEqual([])

      await answered('/repos/o/r1', quota(0, nowSeconds() + 3600))
      const second = watch(guard.waitForRoom())
      expect(await until(() => second.ready)).toBe(true)
      expect(rateLimitCalls()).toBe(0)
      expect(quotaLines().filter(line => !line.startsWith('QUOTA_GUARD'))).toEqual([])
    })
  })

  describe('P-B-18: a pause in the repo loop', () => {
    const LABELS = { restrictedRepos: { exclude: ['.github'] }, labels: [{ name: 'bug', color: 'ff0000' }] }
    // Listed repos that already have the label
    function repos (names) {
      installationRepos(gh, names.map(name => ({ name })))
      for (const name of names) {
        gh.on('GET', `/repos/o/${name}`, [200, { name, owner: { login: 'o' }, default_branch: 'main' }])
        gh.on('GET', `/repos/o/${name}/labels`, [200, [{ name: 'bug', color: 'ff0000' }]])
      }
    }
    const started = name => gh.calls.some(c => c.path === `/repos/o/${name}` || c.path.startsWith(`/repos/o/${name}/`))
    const finished = name => gh.calls.some(c => c.path === `/repos/o/${name}/labels`)
    // The listing leaves 9,000 calls; every repo's answer leaves 4,999 in the same window
    const belowAfterTheListing = reset => gh.rateLimit(call => quota(call.path === '/installation/repositories' ? 9000 : 4999, reset))

    it('P-B-18: one repo at a time: after a repo whose answers fall below the floor, the next repo starts at the reset plus 5 s, once /rate_limit has room', async () => {
      process.env.SS_REPO_CONCURRENCY = '1'
      const reset = nowSeconds() + 60
      repos(['r1', 'r2'])
      belowAfterTheListing(reset)
      rateLimitAnswers(rateLimitAnswer(14000, reset + 3600))
      const guard = newGuard(octokit, { floor: 5000, log })
      const { settings } = newSettings({ octokit, config: LABELS, run: { guard }, log })

      const run = watch(settings.updateAll())

      expect(await until(() => finished('r1'))).toBe(true)
      expect(await parked(1)).toBe(true)
      await settle(gh)
      expect(started('r2')).toBe(false)
      expect(quotaLines()).toContain(`QUOTA_PAUSE remaining=4999 floor=5000 resume_at=${iso(reset + 5)}`)

      jest.advanceTimersByTime(64999)
      await settle(gh)
      expect(started('r2')).toBe(false)
      expect(rateLimitCalls()).toBe(0)

      jest.advanceTimersByTime(1)
      expect(await until(() => run.ready)).toBe(true)
      expect(finished('r2')).toBe(true)
      expect(rateLimitCalls()).toBe(1)
    })

    it('P-B-18: four workers: the repos in flight finish, no other repo starts before the reset, and the workers share one pause: one QUOTA_PAUSE, one GET /rate_limit', async () => {
      const reset = nowSeconds() + 60
      repos(['r1', 'r2', 'r3', 'r4', 'r5', 'r6'])
      belowAfterTheListing(reset)
      rateLimitAnswers(rateLimitAnswer(14000, reset + 3600))
      const guard = newGuard(octokit, { floor: 5000, log })
      const { settings } = newSettings({ octokit, config: LABELS, run: { guard }, log })

      const run = watch(settings.updateAll())

      expect(await until(() => ['r1', 'r2', 'r3', 'r4'].every(finished))).toBe(true)
      expect(await parked(1)).toBe(true)
      await settle(gh)
      expect(['r5', 'r6'].filter(started)).toEqual([])

      jest.advanceTimersByTime(65000)
      expect(await until(() => run.ready)).toBe(true)
      expect(['r5', 'r6'].every(finished)).toBe(true)
      expect(rateLimitCalls()).toBe(1)
      expect(quotaLines().filter(line => line.startsWith('QUOTA_PAUSE'))).toHaveLength(1)
      expect(quotaLines().filter(line => line.startsWith('QUOTA_RESUME'))).toHaveLength(1)
    })
  })

  it('P-B-19: after the reset the guard asks GET /rate_limit: below the floor it waits for the next reset, at or above it logs QUOTA_RESUME and gives room', async () => {
    const guard = newGuard(octokit, { floor: 5000, log })
    const first = nowSeconds() + 60
    const second = first + 3600
    await answered('/repos/o/r1', quota(4000, first))
    rateLimitAnswers(rateLimitAnswer(3000, second), rateLimitAnswer(14000, second + 3600))

    const room = watch(guard.waitForRoom())
    expect(await parked(1)).toBe(true)
    await settle(gh)
    expect(room.ready).toBe(false)
    expect(rateLimitCalls()).toBe(0)

    jest.advanceTimersByTime(65000)
    expect(await until(() => rateLimitCalls() === 1)).toBe(true)
    expect(await parked(2)).toBe(true)
    await settle(gh)
    expect(room.ready).toBe(false)

    jest.advanceTimersByTime((second - first) * 1000 - 1)
    await settle(gh)
    expect(rateLimitCalls()).toBe(1)
    expect(room.ready).toBe(false)

    jest.advanceTimersByTime(1)
    expect(await until(() => room.ready)).toBe(true)
    expect(rateLimitCalls()).toBe(2)
    expect(quotaLines().filter(line => line.startsWith('QUOTA_RESUME'))).toEqual([`QUOTA_RESUME waited_s=${65 + 3600} remaining=14000`])
  })

  it('P-B-19: after a pause, a /rate_limit answer below the floor keeps the run waiting, also when the pod\'s clock is ahead of GitHub\'s and another window is open', async () => {
    const guard = newGuard(octokit, { floor: 5000, log })
    const reset = nowSeconds() + 60
    await answered('/repos/o/r1', quota(12000, nowSeconds() + 50 * 60))
    await answered('/repos/o/r2', quota(4000, reset))
    // GitHub has not reset the window yet, while the pod's clock is 5 s past its reset
    rateLimitAnswers(rateLimitAnswer(4000, reset), rateLimitAnswer(14000, reset + 3600))

    const room = watch(guard.waitForRoom())
    expect(await parked(1)).toBe(true)
    jest.advanceTimersByTime(65000)
    expect(await until(() => rateLimitCalls() === 1)).toBe(true)
    expect(await parked(2)).toBe(true)
    await settle(gh)
    expect(room.ready).toBe(false)

    jest.advanceTimersByTime(5000)
    expect(await until(() => room.ready)).toBe(true)
    expect(rateLimitCalls()).toBe(2)
    expect(quotaLines().filter(line => line.startsWith('QUOTA_PAUSE'))).toHaveLength(2)
  })

  describe('P-B-20: without a live reading, GET /rate_limit decides', () => {
    it('P-B-20: the first decision asks GET /rate_limit once; 9,000 is room, and the next decision uses that reading', async () => {
      const guard = newGuard(octokit, { floor: 5000, log })
      rateLimitAnswers(rateLimitAnswer(9000, nowSeconds() + 3600))

      const first = watch(guard.waitForRoom())
      expect(await until(() => first.ready)).toBe(true)
      const second = watch(guard.waitForRoom())
      expect(await until(() => second.ready)).toBe(true)

      expect(gh.calls.map(c => c.path)).toEqual(['/rate_limit'])
    })

    it('P-B-20: a reading whose reset has passed is not used: a stale low reading causes no pause when /rate_limit answers 14,000', async () => {
      const guard = newGuard(octokit, { floor: 5000, log })
      await answered('/repos/o/r1', quota(100, nowSeconds() + 10))
      jest.advanceTimersByTime(11000)
      rateLimitAnswers(rateLimitAnswer(14000, nowSeconds() + 3600))

      const room = watch(guard.waitForRoom())

      expect(await until(() => room.ready)).toBe(true)
      expect(rateLimitCalls()).toBe(1)
      expect(quotaLines().filter(line => line.startsWith('QUOTA_PAUSE'))).toEqual([])
    })

    it('P-B-20: /rate_limit answers 4,000 with a reset 60 s ahead: no room before the reset plus 5 s', async () => {
      const guard = newGuard(octokit, { floor: 5000, log })
      const reset = nowSeconds() + 60
      rateLimitAnswers(rateLimitAnswer(4000, reset), rateLimitAnswer(14000, reset + 3600))

      const room = watch(guard.waitForRoom())
      expect(await until(() => rateLimitCalls() === 1)).toBe(true)
      expect(await parked(1)).toBe(true)
      await settle(gh)
      expect(room.ready).toBe(false)

      jest.advanceTimersByTime(64999)
      await settle(gh)
      expect(room.ready).toBe(false)

      jest.advanceTimersByTime(1)
      expect(await until(() => room.ready)).toBe(true)
      expect(rateLimitCalls()).toBe(2)
    })
  })

  it('P-B-21: with no rate-limit headers seen and GET /rate_limit failing: QUOTA_UNKNOWN, no room, and a new reading 60 s later; the guard\'s own request is not retried', async () => {
    octokit = createOctokit({ retry: { enabled: true } })
    gh.rateLimit(null)
    rateLimitAnswers([500, { message: 'Server Error' }], rateLimitAnswer(9000, nowSeconds() + 3600))
    const guard = newGuard(octokit, { floor: 5000, log })

    const room = watch(guard.waitForRoom())

    // The retry plugin starts each request from a timer, so the clock moves on a second at a time, for at most
    // `seconds`, and after each second the request's answer gets up to 200 ms of real time to arrive
    const tickUntil = async (done, seconds) => {
      for (let second = 0; second < seconds && !done(); second++) {
        jest.advanceTimersByTime(1000)
        await until(done, 200)
      }
      return done()
    }
    expect(await tickUntil(() => lines('warn').length > 0, 10)).toBe(true)
    expect(lines('warn')).toEqual(['QUOTA_UNKNOWN error=500 retry_s=60'])
    const failedAt = Date.now()

    jest.advanceTimersByTime(59000)
    await settle(gh)
    expect(rateLimitCalls()).toBe(1)
    expect(room.ready).toBe(false)
    expect(room.error).toBeUndefined()

    expect(await tickUntil(() => room.ready, 11)).toBe(true)
    expect(Date.now()).toBeLessThanOrEqual(failedAt + 70000)
    expect(rateLimitCalls()).toBe(2)
  })

  describe('P-B-22: the lowest remaining among open windows', () => {
    it('P-B-22: answers alternate 12,000 (reset in 50 min) and 4,000 (reset in 10 min): the guard uses 4,000 and pauses until the earlier reset', async () => {
      const guard = newGuard(octokit, { floor: 5000, log })
      const later = nowSeconds() + 50 * 60
      const earlier = nowSeconds() + 10 * 60
      await answered('/repos/o/r1', quota(12000, later))
      await answered('/repos/o/r2', quota(4000, earlier))
      await answered('/repos/o/r3', quota(12000, later))
      await answered('/repos/o/r4', quota(4000, earlier))
      rateLimitAnswers(rateLimitAnswer(14000, nowSeconds() + 3600))

      const room = watch(guard.waitForRoom())
      await settle(gh)
      expect(room.ready).toBe(false)
      expect(quotaLines()).toContain(`QUOTA_PAUSE remaining=4000 floor=5000 resume_at=${iso(earlier + 5)}`)

      jest.advanceTimersByTime(10 * 60 * 1000 + 5000 - 1)
      await settle(gh)
      expect(room.ready).toBe(false)
      expect(rateLimitCalls()).toBe(0)

      jest.advanceTimersByTime(1)
      expect(await until(() => room.ready)).toBe(true)
    })

    it('P-B-22: within one window, an answer that arrives late with more left does not lift the reading', async () => {
      const guard = newGuard(octokit, { floor: 5000, log })
      const reset = nowSeconds() + 60
      await answered('/repos/o/r1', quota(4900, reset))
      await answered('/repos/o/r2', quota(5100, reset))

      const room = watch(guard.waitForRoom())
      await settle(gh)

      expect(room.ready).toBe(false)
      expect(quotaLines()).toContain(`QUOTA_PAUSE remaining=4900 floor=5000 resume_at=${iso(reset + 5)}`)
    })
  })

  describe('P-B-23: which answers make the reading', () => {
    it('P-B-23: an answer without x-ratelimit-resource counts as core', async () => {
      const guard = newGuard(octokit, { floor: 5000, log })
      const reset = nowSeconds() + 60
      await answered('/repos/o/r1', quota(4000, reset, null))

      const room = watch(guard.waitForRoom())
      await settle(gh)

      expect(room.ready).toBe(false)
      expect(quotaLines()).toContain(`QUOTA_PAUSE remaining=4000 floor=5000 resume_at=${iso(reset + 5)}`)
    })

    it('P-B-23: a low remaining on a search answer causes no pause', async () => {
      const guard = newGuard(octokit, { floor: 5000, log })
      const reset = nowSeconds() + 60
      await answered('/repos/o/r1', quota(9000, reset))
      gh.on('GET', '/search/repositories', [200, { items: [] }, quota(10, reset, 'search')])
      await octokit.request('GET /search/repositories', { q: 'org:o' })

      const room = watch(guard.waitForRoom())

      expect(await until(() => room.ready)).toBe(true)
      expect(rateLimitCalls()).toBe(0)
    })

    it('P-B-23: an answer whose reset is more than two hours ahead leaves the reading alone', async () => {
      const guard = newGuard(octokit, { floor: 5000, log })
      await answered('/repos/o/r1', quota(9000, nowSeconds() + 3600))
      await answered('/repos/o/r2', quota(100, nowSeconds() + 10 * 24 * 3600))

      const room = watch(guard.waitForRoom())

      expect(await until(() => room.ready)).toBe(true)
      expect(rateLimitCalls()).toBe(0)
    })

    it('P-B-23: a /rate_limit answer whose reset is days ahead is no reading: QUOTA_UNKNOWN, not a pause', async () => {
      const guard = newGuard(octokit, { floor: 5000, log })
      rateLimitAnswers(rateLimitAnswer(100, nowSeconds() + 30 * 24 * 3600))

      const room = watch(guard.waitForRoom())

      expect(await until(() => lines('warn').length > 0)).toBe(true)
      expect(lines('warn')).toEqual([expect.stringMatching(/^QUOTA_UNKNOWN error=".*" retry_s=60$/)])
      expect(quotaLines()).toEqual([])
      expect(room.ready).toBe(false)
    })

    it('P-B-23: a low remaining on the answer of POST /app/installations/{id}/access_tokens causes no pause', async () => {
      const guard = newGuard(octokit, { floor: 5000, log })
      const reset = nowSeconds() + 60
      await answered('/repos/o/r1', quota(9000, reset))
      gh.on('POST', '/app/installations/1/access_tokens', [201, { token: 'new' }, quota(100, reset)])
      await octokit.request('POST /app/installations/{installation_id}/access_tokens', { installation_id: 1 })

      const room = watch(guard.waitForRoom())

      expect(await until(() => room.ready)).toBe(true)
      expect(rateLimitCalls()).toBe(0)
    })
  })

  describe('P-B-24: the QUOTA_* lines', () => {
    it('P-B-24: a run that starts, pauses and resumes logs QUOTA_GUARD once from a real reading, then QUOTA_PAUSE and QUOTA_RESUME', async () => {
      const guard = newGuard(octokit, { floor: 5000, log })
      const reset = nowSeconds() + 60
      rateLimitAnswers(rateLimitAnswer(4000, reset), rateLimitAnswer(14000, reset + 3600))

      const room = watch(guard.waitForRoom())
      expect(await until(() => rateLimitCalls() === 1)).toBe(true)
      expect(await parked(1)).toBe(true)
      await settle(gh)
      jest.advanceTimersByTime(65000)
      expect(await until(() => room.ready)).toBe(true)
      const next = watch(guard.waitForRoom())
      expect(await until(() => next.ready)).toBe(true)

      expect(quotaLines()).toEqual([
        `QUOTA_GUARD floor=5000 remaining=4000 reset=${iso(reset)}`,
        `QUOTA_PAUSE remaining=4000 floor=5000 resume_at=${iso(reset + 5)}`,
        'QUOTA_RESUME waited_s=65 remaining=14000'
      ])
      expect(lines('warn')).toEqual([])
    })

    it('P-B-24: QUOTA_GUARD waits for a real reading: after a QUOTA_UNKNOWN it comes from the reading that follows', async () => {
      gh.rateLimit(null)
      const reset = nowSeconds() + 3600
      rateLimitAnswers([502, { message: 'Bad Gateway' }], rateLimitAnswer(9000, reset))
      const guard = newGuard(octokit, { floor: 5000, log })

      const room = watch(guard.waitForRoom())
      expect(await until(() => rateLimitCalls() === 1)).toBe(true)
      expect(await parked(1)).toBe(true)
      await settle(gh)
      jest.advanceTimersByTime(60000)
      expect(await until(() => room.ready)).toBe(true)

      expect(lines('warn')).toEqual(['QUOTA_UNKNOWN error=502 retry_s=60'])
      expect(quotaLines()).toEqual([`QUOTA_GUARD floor=5000 remaining=9000 reset=${iso(reset)}`])
    })
  })
})
