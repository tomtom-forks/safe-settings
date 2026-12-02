/* eslint-disable no-undef */
const nock = require('nock')
const { createOctokit, recordRequests, api, fakeGitHub, until, settle } = require('./github')

describe('test seam: ProbotOctokit on nock', () => {
  beforeAll(() => nock.disableNetConnect())
  afterAll(() => nock.enableNetConnect())
  afterEach(() => nock.cleanAll())

  it('answers a request from nock and lets hook.after see the rate-limit headers', async () => {
    api().get('/repos/o/r').reply(200, { default_branch: 'main' }, {
      'x-ratelimit-remaining': '4321',
      'x-ratelimit-reset': '1800000000',
      'x-ratelimit-resource': 'core'
    })
    const octokit = createOctokit()
    const seen = []
    octokit.hook.after('request', (response, options) => {
      seen.push({ url: options.url, headers: response.headers })
    })

    const res = await octokit.repos.get({ owner: 'o', repo: 'r' })

    expect(res.data.default_branch).toBe('main')
    expect(seen).toHaveLength(1)
    expect(seen[0].url).toBe('/repos/{owner}/{repo}')
    expect(seen[0].headers['x-ratelimit-remaining']).toBe('4321')
    expect(seen[0].headers['x-ratelimit-resource']).toBe('core')
  })

  it('does not retry a 500 and records the failed request once', async () => {
    api().get('/repos/o/r').once().reply(500, { message: 'boom' })
    const octokit = createOctokit()
    const requests = recordRequests(octokit)

    await expect(octokit.repos.get({ owner: 'o', repo: 'r' })).rejects.toMatchObject({ status: 500 })

    expect(requests).toEqual([{ method: 'GET', url: '/repos/{owner}/{repo}', status: 500 }])
    expect(nock.isDone()).toBe(true)
  })

  it('refuses a request nock was not told about', async () => {
    const octokit = createOctokit()
    await expect(octokit.repos.get({ owner: 'o', repo: 'unlisted' })).rejects.toBeDefined()
  })
})

// nock answers through Node's own timers module, which fake timers leave real, and a slow CI runner adds real
// time between event-loop turns: the helpers that wait for a run must wait by real time, not count turns.
describe('test seam: waiting under fake timers', () => {
  const realTimers = require('timers')

  beforeAll(() => nock.disableNetConnect())
  afterAll(() => nock.enableNetConnect())
  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-12-01T10:00:00Z'), doNotFake: ['nextTick', 'setImmediate'] }))
  afterEach(() => {
    jest.useRealTimers()
    nock.cleanAll()
  })

  it('settle() waits by real time: with a 500 ms quiet window, it returns after an answer whose handling takes 30 ms of real time', async () => {
    const gh = fakeGitHub()
    gh.on('GET', '/repos/o/r1', [200, {}])
    // Once its answer is handled, 30 ms of real time after it arrives, the client starts a fake 60 s timer
    createOctokit().request('GET /repos/o/r1')
      .then(() => new Promise(resolve => realTimers.setTimeout(resolve, 30)))
      .then(() => setTimeout(() => {}, 60000))

    await settle(gh, 500)

    expect(gh.calls.map(c => c.path)).toEqual(['/repos/o/r1'])
    expect(jest.getTimerCount()).toBe(1)
  })

  it('until() waits by real time: a condition that comes true 1 s of real time later', async () => {
    let done = false
    realTimers.setTimeout(() => { done = true }, 1000)

    expect(await until(() => done)).toBe(true)
  })
})
