/* eslint-disable no-undef */
// The entry-point test seam: index.js on a fake robot, with the real Settings and Probot's client on nock.
const nock = require('nock')
const { fakeGitHub, until } = require('./github')
const { createRobot, adminRepo, managedRepos, deliveries, repoRequests } = require('./robot')

describe('test seam: index.js on a fake robot', () => {
  let gh
  let r

  beforeAll(() => nock.disableNetConnect())
  afterAll(() => nock.enableNetConnect())
  beforeEach(() => {
    gh = fakeGitHub()
    r = createRobot(gh)
    adminRepo(gh)
    managedRepos(gh, ['r1', 'r2'])
  })
  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
    nock.cleanAll()
  })

  const checkRunPosted = () => gh.calls.some(c => c.method === 'POST' && c.path === '/repos/o/admin/check-runs')
  const reconciled = () => r.lines('info').some(line => line.startsWith('RECONCILE_DONE'))

  it('answers the info() call index.js makes when it loads', async () => {
    r.load()

    expect(await until(() => gh.counts()['GET /app'] === 1)).toBe(true)
    expect(gh.counts()['GET /app/installations']).toBe(1)
  })

  it('a repository.edited delivery reaches nock through the real Settings', async () => {
    r.load()

    await r.receive(deliveries.repositoryEdited('r1'))

    const counts = gh.counts()
    expect(counts['GET /repos/o/admin/contents/.github%2Fsettings.yml']).toBe(1)
    expect(counts['GET /repos/o/r1']).toBe(1)
    expect(counts['GET /repos/o/r1/labels']).toBe(1)
    expect(counts['POST /repos/o/admin/check-runs']).toBe(1)
    expect(gh.writes().map(c => `${c.method} ${c.path}`)).toEqual(['POST /repos/o/admin/check-runs'])
    expect(gh.calls.filter(c => c.path.startsWith('/repos/o/r2'))).toEqual([])
  })

  it('under fake timers, a delivery sent from a timer that jest.advanceTimersByTime fires reaches nock', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })
    r.load()
    let delivered
    setTimeout(() => { delivered = r.receive(deliveries.repositoryEdited('r1')) }, 60000)

    jest.advanceTimersByTime(59999)
    expect(delivered).toBeUndefined()
    jest.advanceTimersByTime(1)

    expect(await until(checkRunPosted)).toBe(true)
    await delivered
    expect(gh.counts()['GET /repos/o/r1/labels']).toBe(1)
  })

  it('a CRON tick of index.js starts a run that reaches every listed repo', async () => {
    r.load({ cron: '0 * * * *' })
    expect(r.scheduled.map(s => s.expression)).toEqual(['0 * * * *'])

    r.scheduled[0].task()

    expect(await until(reconciled)).toBe(true)
    expect(repoRequests(gh).map(c => c.path).sort()).toEqual(['/repos/o/r1', '/repos/o/r1/labels', '/repos/o/r2', '/repos/o/r2/labels'])
  })

  it('a full-sync.js run starts a run that reaches every listed repo, and its process does not exit with an error', async () => {
    const exit = r.runFullSync()

    expect(await until(() => r.lines('info').includes('Full sync completed successfully.'))).toBe(true)
    expect(repoRequests(gh).map(c => c.path).sort()).toEqual(['/repos/o/r1', '/repos/o/r1/labels', '/repos/o/r2', '/repos/o/r2/labels'])
    expect(exit).not.toHaveBeenCalled()
  })
})
