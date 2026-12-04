// TomTom: the quota guard of a paced run.
//
// An org-wide run reads every repo, tens of thousands of calls against the installation's 15,000 an hour, which
// webhook syncs share. A paced run (index.js builds one for the CRON tick, full-sync.js, a settings.yml push or PR
// dry run and an org-level ruleset event) asks its guard before it loads its config and before each repo. While
// fewer than `floor` calls are left, the guard keeps it waiting for the quota's reset, so webhooks keep their share.
//
// Readings come from the x-ratelimit-* headers of the run's own answers, error answers (a 304) included. An answer
// without x-ratelimit-resource counts as core; other resources (search) and the App's own requests (paths under
// /app, such as the installation-token request a long run makes about hourly) are left out. Each core window, keyed
// on its reset, keeps the lowest remaining seen in it, as concurrent answers can arrive out of order, and the
// reading is the lowest remaining among the windows whose reset is still ahead. Without one, the guard asks
// GET /rate_limit, which costs nothing, with retries off so that a failure shows at once.
//
// waitForRoom() never rejects. A repo-loop worker that got a rejection would end, and the run would report while
// the other workers still run. Callers that ask while a wait is in progress share it, so one pause logs one
// QUOTA_PAUSE and sends one GET /rate_limit per reset. Without a reading it fails closed: QUOTA_UNKNOWN, and a new
// reading 60 s later.
const AFTER_RESET_MS = 5 * 1000
const UNKNOWN_RETRY_S = 60
// A core window resets within the hour. A reset further ahead than this is not a reading: it would hold a window
// open, and a wait for it would overflow setTimeout.
const MAX_RESET_AHEAD_MS = 2 * 3600 * 1000

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// The path of a request's url, which is a route ('/repos/{owner}/{repo}') or a full URL (a page of a listing)
function pathOf (url) {
  const path = /^https?:/.test(url) ? new URL(url).pathname : String(url).split('?')[0]
  return path.replace(/^\/api\/v3(?=\/)/, '')
}

function wholeNumber (value) {
  const number = Number(value)
  return value !== undefined && value !== null && value !== '' && Number.isInteger(number) && number >= 0 ? number : null
}

const isoOf = seconds => new Date(seconds * 1000).toISOString()

class QuotaGuard {
  // `github` is the run's client: the guard reads its answers. `log` is the run's logger.
  constructor (github, { floor = 5000, log }) {
    this.github = github
    this.floor = floor
    this.log = log
    this.windows = new Map() // reset (epoch seconds) -> the lowest remaining seen in that core window
    this.waiting = null
    this.guardLogged = false
    github.hook.after('request', (response, options) => this.record(response, options))
    github.hook.error('request', (error, options) => {
      this.record(error.response, options)
      throw error
    })
  }

  // Resolves when the run may start its config load or its next repo. A floor of 0 never pauses.
  waitForRoom () {
    if (!(this.floor > 0)) {
      return Promise.resolve()
    }
    if (!this.waiting) {
      const reading = this.reading()
      if (reading && reading.remaining >= this.floor) {
        this.logGuard(reading)
        return Promise.resolve()
      }
      this.waiting = this.wait(reading).finally(() => { this.waiting = null })
    }
    return this.waiting
  }

  async wait (reading) {
    let pausedAt = null
    let ask = !reading
    for (;;) {
      try {
        if (ask) {
          const answer = await this.askRateLimit()
          if (!answer) {
            await sleep(UNKNOWN_RETRY_S * 1000)
            reading = this.reading()
            ask = !reading
            continue
          }
          // The answer decides even when the pod's clock says its window has reset (GitHub's clock can be behind),
          // and another open window can be lower still
          const live = this.reading()
          reading = live && live.remaining < answer.remaining ? live : answer
          ask = false
        }
        this.logGuard(reading)
        if (reading.remaining >= this.floor) {
          if (pausedAt !== null) {
            this.log.info(`QUOTA_RESUME waited_s=${Math.round((Date.now() - pausedAt) / 1000)} remaining=${reading.remaining}`)
          }
          return
        }
        if (pausedAt === null) {
          pausedAt = Date.now()
        }
        const resumeAt = reading.reset * 1000 + AFTER_RESET_MS
        this.log.info(`QUOTA_PAUSE remaining=${reading.remaining} floor=${this.floor} resume_at=${new Date(resumeAt).toISOString()}`)
        // Repos already started finish meanwhile; their answers keep the readings current
        await sleep(Math.max(resumeAt - Date.now(), AFTER_RESET_MS))
        ask = true
      } catch (error) {
        this.log.warn(`QUOTA_UNKNOWN error=${JSON.stringify(String(error && error.message))} retry_s=${UNKNOWN_RETRY_S}`)
        await sleep(UNKNOWN_RETRY_S * 1000)
        reading = this.reading()
        ask = !reading
      }
    }
  }

  // GET /rate_limit, without retries: its core window, or null after logging QUOTA_UNKNOWN
  async askRateLimit () {
    try {
      const { data } = await this.github.request('GET /rate_limit', { request: { retries: 0 } })
      const core = (data && data.resources && data.resources.core) || {}
      const remaining = wholeNumber(core.remaining)
      const reset = wholeNumber(core.reset)
      if (remaining === null || reset === null) {
        throw new Error('no core window in the answer')
      }
      if (!this.note(remaining, reset)) {
        throw new Error(`core window resets more than two hours ahead: ${reset}`)
      }
      return { remaining, reset }
    } catch (error) {
      const what = error.status || JSON.stringify(String(error.message))
      this.log.warn(`QUOTA_UNKNOWN error=${what} retry_s=${UNKNOWN_RETRY_S}`)
      return null
    }
  }

  // One answer of the run's client. The guard's own GET /rate_limit is read from its body instead.
  record (response, options) {
    const headers = response && response.headers
    if (!headers || !options) {
      return
    }
    const path = pathOf(options.url)
    if (/^\/app(\/|$)/.test(path) || path === '/rate_limit') {
      return
    }
    const resource = headers['x-ratelimit-resource']
    if (resource !== undefined && resource !== 'core') {
      return
    }
    const remaining = wholeNumber(headers['x-ratelimit-remaining'])
    const reset = wholeNumber(headers['x-ratelimit-reset'])
    if (remaining !== null && reset !== null) {
      this.note(remaining, reset)
    }
  }

  // Keeps a reading of a core window, unless its reset is implausibly far ahead. Says whether it kept it.
  note (remaining, reset) {
    if (reset * 1000 > Date.now() + MAX_RESET_AHEAD_MS) {
      return false
    }
    const seen = this.windows.get(reset)
    if (seen === undefined || remaining < seen) {
      this.windows.set(reset, remaining)
    }
    return true
  }

  // The lowest remaining among the core windows whose reset is still ahead, as { remaining, reset }, or null
  reading () {
    const now = Date.now()
    let lowest = null
    for (const [reset, remaining] of this.windows) {
      if (reset * 1000 <= now) {
        this.windows.delete(reset)
      } else if (!lowest || remaining < lowest.remaining) {
        lowest = { remaining, reset }
      }
    }
    return lowest
  }

  // Once per run, at its first decision, from a real reading
  logGuard (reading) {
    if (!this.guardLogged) {
      this.guardLogged = true
      this.log.info(`QUOTA_GUARD floor=${this.floor} remaining=${reading.remaining} reset=${isoOf(reading.reset)}`)
    }
  }
}

module.exports = QuotaGuard
