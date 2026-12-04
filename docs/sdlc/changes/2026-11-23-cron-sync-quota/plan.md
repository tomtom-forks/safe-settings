# Plan: Nightly full sync in prod within the GitHub API quota

> **For agentic workers:** REQUIRED PHASE COMMAND: Run `/tt-agentic-sdlc:implement` with this file's path to execute this plan. It runs one slice per session, and only a slice with tasks. The program design below is binding: build the call trees as drawn, and turn each behaviour into a failing test before you write the code.

**Date:** 2026-11-24
**Artifact:** plan
**Design:** [change-design.md](change-design.md)
**References:** [tomtom-forks/safe-settings#29](https://github.com/tomtom-forks/safe-settings/pull/29) (the design PR) · cost model in [`analysis/`](analysis/) · tomtom-internal/safe-settings-deployment (dev chart, values, operations guide)
**Strategy:** slices
**Test command:** `npm run test:unit`
**Status:** Approved
**Template version:** default/0.3.3

**Plugin version:** 0.7.11
**Agent Sessions:** claude-code: 8c373795-83b8-40b9-ac04-0d0f08d44165
**Agent Sessions:** claude-code: e47eb7bc-35d5-425d-8a02-8ea64a77c2a7
**Agent Sessions:** claude-code: 085c6881-60b3-4fd2-b80b-07247d8ea79d
**Agent Sessions:** claude-code: 26a3f9d3-f61b-4802-89d6-70edeb0a7b50

---

## Program design

### R0 — Headline

A full sync was estimated at 100–200k GitHub requests against an allowance of 15,000 an hour, so prod runs none. This change cuts one to ~37,000 requests and paces every org-wide run so webhooks keep 5,000 an hour; a `settings.yml` pull request's check takes hours. Long runs follow config merges and newer pushes. A nightly dev job reports its outcome.

### R1 — The whole flow

```mermaid
flowchart LR
    subgraph legend["legend"]
      direction LR
      L1["unchanged"]:::same
      L2["added"]:::added
      L3["modified"]:::changed
      L4["removed"]:::removed
      L1 ~~~ L2 ~~~ L3 ~~~ L4
    end

    wh["GitHub webhooks<br/>push, repository_ruleset, check_run, repository events"]:::same
    cj["CronJob safe-settings-full-sync (slice 4)<br/>NEW in the dev chart, 18:00Z"]:::added
    fs["full-sync.js<br/>paced call (slice 2); FULL_SYNC_DONE, exit 0 only when complete (slice 4)"]:::changed
    idx["index.js entry points<br/>run options: paced and check-run target (slice 2), branch to follow (slice 3)"]:::changed
    loop["Settings.eachRepositoryRepos<br/>quota guard (slice 2), then branch check (slice 3), before each repo"]:::changed
    qg["lib/quotaGuard.js (slice 2)<br/>NEW below 5,000 left: wait for the reset"]:::added
    bh["Settings.BranchHead (slice 3)<br/>NEW branch moved: reload, or stop a dry run"]:::added
    pl["plugins (slice 1)<br/>cuts a–e, NOP waits for pending calls"]:::changed
    rc["lib/runCache.js (slice 1)<br/>NEW repo, security managers, team grants, once per run"]:::added
    hr["Settings.handleResults<br/>NOP path without a check run (slice 1); check-run placement (slice 2); repos= count, NOP_CHANGE lines (slice 4)"]:::changed
    api[("GitHub API<br/>15,000 requests an hour")]:::same
    waste["writes that change nothing (slice 1)<br/>protection PUT, alert PUT, org-role team DELETE, archived collaborator PUT"]:::removed

    wh --> idx
    cj --> fs --> idx
    idx --> loop
    loop --> qg
    loop --> bh
    loop --> pl
    pl --> rc
    pl --> api
    rc --> api
    qg -.->|"GET /rate_limit and response headers"| api
    loop --> hr
    pl -.-> waste

    classDef same fill:#f6f8fa,stroke:#8c959f,stroke-width:1px,color:#24292f
    classDef added fill:#dafbe1,stroke:#2da44e,stroke-width:3px,color:#24292f
    classDef changed fill:#fff8c5,stroke:#bf8700,stroke-width:3px,color:#24292f
    classDef removed fill:#ffebe9,stroke:#cf222e,stroke-width:2px,stroke-dasharray:4 3,color:#24292f
```

Follow the loop node: every org-wide run now passes the quota guard and then the branch check before each repo, and the plugins read repos, security managers and team grants through the run cache. The dashed node is what the cuts stop sending.

### R2 — Seams — where the change attaches to existing code

```diff
  tomtom-forks/safe-settings
+ ├── index.js                       # run options: guard and check-run target (slice 2), branch and reload loader (slice 3); start check (slice 2) and branch baseline (slice 3) before settings.yml; paced note on a dry run's check run (slice 2)
+ ├── full-sync.js                   # paced syncInstallation call (slice 2); complete flag, FULL_SYNC_DONE, explicit exit, SIGTERM and error handlers, header note (slice 4)
+ ├── Dockerfile                     # slice 4: copies full-sync.js into the image
+ ├── TOMTOM.md                      # each slice's patch-set row and markers; SS_QUOTA_FLOOR (slice 2); the CRON note (slice 4)
  ├── lib/
+ │   ├── quotaGuard.js              # slice 2, NEW: readings from response headers, floor decision, GET /rate_limit without retries, QUOTA_* lines
+ │   ├── runCache.js                # slice 1, NEW: repo, security-manager and team-grant caches of one run, keyed on the run's Octokit client
+ │   ├── settings.js                # archived collaborators mode, listing mark, NOP path without a check run (slice 1); guard per repo, check-run placement (slice 2); BranchHead, branch check per repo, reload or stop, loadConfigMap (slice 3); listed/visited, lookup, config and listing flags, complete flag, repos=, NOP_CHANGE, per-repo error rows (slice 4)
+ │   ├── env.js                     # slice 2: SS_QUOTA_FLOOR, default 5000
+ │   ├── nopcommand.js              # slice 4: keeps the endpoint's HTTP method
  │   ├── configManager.js           # loadGlobalSettingsYaml(), called again by a reload
  │   └── plugins/
+ │       ├── diffable.js            # slice 1: NOP waits for pending changes before returning its rows
+ │       ├── branches.js            # slice 1: four more protection flags flattened; repo from the run cache
+ │       ├── repository.js          # alert state read before writing, repo from and into the run cache, NOP waits, disable rows fixed (slice 1); rename row fixed (slice 4)
+ │       ├── teams.js               # slice 1: grant check in find(); security managers from the run cache
+ │       ├── collaborators.js       # slice 1: removals-only mode for archived repos
+ │       ├── archive.js             # repo from the run cache (slice 1); NOP row names PATCH /repos/{o}/{r} (slice 4)
+ │       └── labels.js              # slice 1: repo from the run cache
  └── test/unit/
+     ├── helpers/github.js          # slice 1, NEW: Probot's ProbotOctokit on nock, throttle and retry off; a Settings run helper; slice 2: default x-ratelimit-* headers on every fake GitHub answer
+     ├── helpers/robot.js           # slice 2, NEW: fake robot that loads index.js with the real Settings; its seam test sits next to it
+     ├── lib/plugins/{branches,repository,teams}.test.js   # slice 1: plugin cases of the cuts
+     ├── lib/settings-cuts.test.js  # slice 1, NEW: request counts and NOP rows of whole runs; slice 3 adds the suborg-read case
+     ├── lib/quotaGuard.test.js     # slice 2, NEW: guard decisions and readings
+     ├── index-paced.test.js        # slice 2, NEW: which entry points are paced; where check runs go
+     ├── index-branch.test.js       # slice 3, NEW: branch check, reload, dry-run stop
+     └── full-sync.test.js          # slice 4, NEW: completion, exit code, FULL_SYNC_DONE, NOP_CHANGE

  tomtom-internal/safe-settings-deployment
  ├── apps/safe-settings-dev/
+ │   ├── templates/cronjob.yaml     # slice 4, NEW: CronJob safe-settings-full-sync, rendered only with fullSync.enabled; its pod mirrors the Deployment's security contexts, /tmp volume, service account, labels and extraEnv
+ │   └── values.yaml                # fullSync block, on for dev, and the comment above CRON (slice 4); image tag per rollout (each slice)
  ├── apps/safe-settings-prod/       # unchanged: prod gets the template with its enablement change
+ ├── docs/OPERATIONS.md             # CronJob row, "Nightly full sync" section, measured cost (slice 4); image-tag rows per rollout (each slice)
+ └── README.md                      # slice 4: names the new section
```

Which entry point starts which run. Everything left of the arrow exists today; what is new carries the slice that builds it, (s2) or (s3).

```text
index.js
├── push to the admin default branch
│   ├── settings.yml changed       :264 → syncAllSettings(run: paced (s2), follow the default branch (s3), check run on payload.after (s2))
│   └── suborg or repo files       :277 → syncSelectedSettings(run: follow the default branch¹ (s3), check run on payload.after (s2))
├── repository_ruleset, org source :339 → syncAllSettings(run: paced (s2), follow the default branch (s3), no check run (s2))
├── check_run.created, admin PR
│   ├── settings.yml changed       :584 → checks.update: paced, can take hours (s2) → syncAllSettings(NOP, run: paced (s2), stop at a newer PR push (s3))
│   └── suborg or repo files       :591 → syncSelectedSettings(NOP, run: stop at a newer PR push¹ (s3))
├── CRON tick :655, full-sync.js   → syncInstallation(nop, { paced: true }) :219 (s2) → syncAllSettings(run: paced (s2), follow the default branch² (s3), no check run (s2))
└── per-repo events :283–:640      → syncSettings → Settings.sync: not paced, no branch check, check run on the newest commit, as today
¹ only while it walks the listing, that is when suborg files changed   ² not in a scheduled NOP run
```

An org-wide run, as a call-stack diff:

```diff
  syncAllSettings(nop, context, repo, ref, run)                    index.js:15
+ ├── run.guard.waitForRoom()                                      # slice 2, paced: the start check, before any config read
+ ├── run.branch.start()                                           # slice 3, follow mode: GET /repos/{o}/admin, then the git ref of its default branch
  ├── ConfigManager.loadGlobalSettingsYaml()                       configManager.js:53
  └── Settings.syncAll(nop, context, repo, config, ref, run)       settings.js:23
+     ├── new Settings(…) → RunCache.begin(github)                 # slice 1: a fresh cache for this run
      ├── loadConfigs() → loadConfigMap('.github/suborgs')         settings.js:332, :672
-     │   └── any read error → "no suborg files"
+     │   └── 404 → no suborg files; any other error fails the config load   # slice 3
      ├── updateOrg()                                              settings.js:337
      ├── updateAll() → eachRepositoryRepos()                      settings.js:499, :616
+     │   ├── marks the run cache as walking the listing (slice 1); listed = the listing's length (slice 4)
      │   └── 4 workers, one repo at a time
+     │       ├── run.guard.waitForRoom()                          # slice 2, paced runs
+     │       ├── checkConfigBranch() → run.branch.check()         # slice 3: at most once a minute; moved: stop a dry run, or reloadConfig()
+     │       │   └── reloadConfig() → run.reload(), loadConfigs()  # slice 3: settings.yml, suborg and repo files; org settings are not re-applied
      │       ├── checkAndProcessRepo() → updateRepos()            settings.js:659, :356
+     │       └── visited += 1 when the repo's step ends           # slice 4
      └── handleResults()                                          settings.js:193
+         ├── RECONCILE_DONE … repos=<visited>/<listed>             # slice 4, full sync only
+         ├── createCheckRun() on run.checkRunSha, or none         settings.js:137, slice 2
+         ├── superseded dry run → checks.update(cancelled), no PR comment, DRY_RUN_SUPERSEDED   # slice 3
+         ├── NOP → one NOP_CHANGE line per row that names an endpoint, before the dedupe   # slice 4
+         └── NOP without payload.check_run → no PR comment and no check-run update   # slice 1
```

One repo, as a call-stack diff. Slice 1 builds all of it:

```diff
  updateRepos(repo, archived)                                      settings.js:345
  ├── Archive.getState() → getRepo()                               archive.js:75, :12
- │   └── GET /repos/{o}/{r}
+ │   └── RunCache.repo() → GET /repos/{o}/{r}, once per repo per run
  ├── Repository.sync()                                            repository.js:61
- │   ├── GET /repos/{o}/{r}                                       repository.js:67
+ │   ├── RunCache.repo(); a PATCH response or a default-branch rename updates the entry
- │   ├── updateSecurity(): PUT or DELETE vulnerability-alerts on every run    repository.js:248
+ │   ├── updateSecurity(): GET vulnerability-alerts (204 on, 404 off), then write only on a difference
- │   └── NOP: returns before its pending calls finish             repository.js:115
+ │   └── NOP: waits for its pending calls, then returns its rows
  ├── child plugins, in parallel                                   settings.js:418
  │   ├── Branches.sync()                                          branches.js:24
- │   │   ├── GET /repos/{o}/{r}                                   branches.js:26
+ │   │   ├── RunCache.repo()
  │   │   └── GET protection → compare(reformatAndReturnBranchProtection()) → PUT on a difference   branches.js:57, :126
+ │   │       # also flattens allow_force_pushes, allow_fork_syncing, block_creations, lock_branch
  │   ├── Labels.find()                                            labels.js:35
- │   │   └── GET /repos/{o}/{r}, as an existence check            labels.js:38
+ │   │   └── RunCache.repo()
  │   └── Teams: Diffable.sync() → find()                          diffable.js:63, teams.js:7
  │       ├── GET /repos/{o}/{r}/teams, all pages
- │       ├── GET /orgs/{org}/security-managers, for every repo    teams.js:40
+ │       ├── RunCache.securityManagers(): once per run; 404 or 410 → []
+ │       ├── drop each listed team that is not in the config and has no repo-level grant
+ │       │   run that walks the listing: RunCache.teamGrants(slug) → GET /orgs/{org}/teams/{slug}/repos, once per team
+ │       │   any other run: GET /orgs/{org}/teams/{slug}/repos/{o}/{r}, 204 granted, 404 not
  │       └── compare → remove() → DELETE /orgs/{org}/teams/{slug}/repos/{o}/{r}   teams.js:121
- ├── Diffable NOP: returns before its pending changes finish      diffable.js:140
+ ├── Diffable NOP: waits for its pending changes, then returns its rows
  └── syncArchivedRepo() → Teams.sync(), Collaborators.sync()      settings.js:459
+     └── Collaborators in removals-only mode: the config is cut to existing access before the compare, so only DELETEs remain
```

The scheduled run, built by slice 4 except its paced call (slice 2):

```text
node full-sync.js                                                  # the CronJob, or by hand
├── SIGTERM or an unhandled error → FULL_SYNC_DONE complete=false with the counts so far → exit 1   # installed before index.js loads
├── appFn(createProbot(), {})                                      # the CronJob sets CRON="", so no in-process tick starts
├── app.syncInstallation(nop, { paced: true })                     index.js:219
│   └── syncAllSettings(…) → Settings.syncAll(…) → the run         # lookup, config and listing flags; listed, visited; errors; paused time
├── complete = all three steps succeeded and visited = listed
├── FULL_SYNC_DONE nop= complete= repos=<visited>/<listed> errors=<repo and plugin pairs> paused_s= duration_s=
└── process.exit(complete ? 0 : 1)
```

**Data the reader needs.** `run` is built by index.js and passed to `Settings.syncAll` and `Settings.syncSelectedRepos`: `guard` (a `QuotaGuard`, paced runs only), `branch` (a `Settings.BranchHead` in follow or stop mode, or none), `reload` (loads `settings.yml` again, as at the start) and `checkRunSha` (`null`: no check run; a sha: that commit; absent: the newest commit, as today). A stop-mode `BranchHead` follows `pull_request.head.ref` and starts from `payload.check_run.head_sha`. A quota reading is `{ remaining, reset }` per core window, keyed on its reset and holding the lowest `remaining` seen in it, as concurrent responses can arrive out of order. `new QuotaGuard(octokit, { floor, log })` adds its hooks to the run's client and logs through the run's logger, so a webhook run's `QUOTA_*` lines carry its delivery id. `waitForRoom()` resolves when a repo may start and never rejects. Callers that ask while a wait is in progress share it, so one pause logs one `QUOTA_PAUSE` and sends one `GET /rate_limit` per reset. `QUOTA_GUARD` is logged once per run, at its first decision; `QUOTA_UNKNOWN error=<status or message> retry_s=60` is a warn line, the other three are info. `env.SS_QUOTA_FLOOR` is a whole number of calls, 5000 when unset or invalid; 0 never pauses. A `Settings` built without a `run` behaves as today. `NopCommand` gains `method`. A run reports on its `Settings` instance: `listed`, `visited`, and whether the lookup, the config load and the listing succeeded.

**Facts behind the seams.** The branch check reads `GET /repos/{o}/admin/git/ref/heads/{branch}`. Probed on the dev admin repo on 2026-11-24, it answers 304 to `If-None-Match` without moving `x-ratelimit-used`, 404 for a missing branch, and works for branch names with `/`. A hook added to a client after Probot builds it wraps outside throttling and retry, so the guard sees each logical request once, 304s included as errors. `request: { retries: 0 }` turns retries off for one request. The run cache lives in its own module because the plugins read it and lib/settings.js requires the plugins; it is keyed on the run's client, as collaborators.js:9 keys its membership cache.

**Test seam.** `test/unit/helpers/github.js` builds Probot's `ProbotOctokit` with throttle and retry off; nock 14 intercepts its global `fetch`, and `octokit.hook.after` sees the rate-limit headers (probed on Node 24 only; CI runs Node 18 and 20). Timer tests use `jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })`, under which nock still intercepts. `test/unit/helpers/robot.js` loads index.js with the real `Settings`; its `robot.auth()` and event contexts hand out clients on nock, and it answers the `info()` call index.js makes at load. Each test loads index.js in a fresh module registry, because index.js keeps the deployment config and `Settings.fileCache` keeps config files across runs. The `CRON` test mocks `node-cron` and calls the scheduled callback; the `full-sync.js` test loads it with `jest.isolateModules`, `createProbot` returning the fake robot and `process.exit` stubbed.

Look twice at the NOP returns at diffable.js:140 and repository.js:115: once they wait, every dry run's rows arrive complete, and rejections that went unhandled now reach each plugin's own catch.

Look twice at the guard call in `eachRepositoryRepos` (slice 2). A rejection there, outside the per-repo `try`, ends its worker: `Promise.all` rejects, and the run reports while the other workers still run. Inside the `try`, a repo would start without room. So `waitForRoom()` never rejects.

### R3 — Behaviour

**The cuts.** A sync stops writing what already matches and reads each repo once.

| P-B-ID | Situation | Result | Proves |
|---|---|---|---|
| <a id="p-b-1"></a>P-B-1 | A protected branch matches its config, and GitHub returns `allow_force_pushes`, `allow_fork_syncing`, `block_creations` and `lock_branch` as `{enabled: <bool>}`, and the apps, teams and users of its allow-lists as objects; or the config sets `block_creations: true` without push restrictions, which GitHub keeps as false (both added 2026-11-30, [deviation row 10](#implementation-deviations)) | No PUT | [G1-AC1](change-design.md#g1-ac1) |
| <a id="p-b-2"></a>P-B-2 | One of those four flags differs, e.g. config `allow_force_pushes: true`, live `{enabled: false}`; or an allow-list differs by slug or login, or `block_creations` differs while push restrictions are set | Exactly one PUT, with the configured value | [G1-AC2](change-design.md#g1-ac2) |
| <a id="p-b-3"></a>P-B-3 | `enableVulnerabilityAlerts` is set | `GET …/vulnerability-alerts` first. `true` with 204, or `false` with 404, writes nothing; `true` with 404 sends one PUT; `false` with 204 sends one DELETE; any other answer (a 403, a 5xx after retries) sends the write, as today | [G1-AC3](change-design.md#g1-ac3) |
| <a id="p-b-7"></a>P-B-7 | Three repos in a full or suborg sync list the same org-role team; a single-repo sync lists it too | The run reads that team's grant list once, paginated, and only when the team is about to lose a grant. The single-repo sync makes one per-repo check and reads no list | [G1-AC5](change-design.md#g1-ac5) |
| <a id="p-b-8"></a>P-B-8 | A full sync of one unchanged active repo with branch protection, teams and Dependabot alerts | Exactly 1 `GET /repos/{o}/{r}`, 1 GET protection per protected branch, 1 GET vulnerability-alerts, 1 GET teams plus follow-up pages, and no write. The run adds 1 security-manager read and the grant lists of [P-B-7](#p-b-7) | [G1-AC7](change-design.md#g1-ac7) |
| <a id="p-b-9"></a>P-B-9 | NOP mode, scheduled or a PR dry run | The cuts make the same reads. A matching repo gets no protection, alert or team-DELETE row, so the PR check run's summary has no row for it; a repo with a real difference gets exactly its row | [G1-AC8](change-design.md#g1-ac8), with [P-B-46](#p-b-46) for the `NOP_CHANGE` clause |
| <a id="p-b-10"></a>P-B-10 | A full sync of three repos whose configs have labels, branches, and only teams | Two `GET /repos/{o}/{r}` in all: one per repo with repository settings, branches or labels, none for the teams-only repo | [G2-AC1](change-design.md#g2-ac1) |
| <a id="p-b-11"></a>P-B-11 | Several repos sync teams in one run | `GET /orgs/{org}/security-managers` once when it succeeds. A 404 or 410 means an empty list, also kept. Any other failure is not kept: the next repo reads again, and the failing repo's team list goes unfiltered into the grant check | [G2-AC2](change-design.md#g2-ac2) |
| <a id="p-b-12"></a>P-B-12 | The repository plugin renames the default branch, or PATCHes it, `main` → `trunk` | The branches plugin of the same run reads and PUTs protection on `trunk` | [G2-AC3](change-design.md#g2-ac3) |
| <a id="p-b-13"></a>P-B-13 | An archived repo whose config adds a collaborator, or changes a collaborator's or a pending invitation's permission | No PUT `…/collaborators/{u}` and no PATCH `…/invitations/{id}`; in NOP mode no row and no summary entry for them | [G3-AC1](change-design.md#g3-ac1), with [P-B-46](#p-b-46) for the `NOP_CHANGE` clause |
| <a id="p-b-14"></a>P-B-14 | An archived repo with a collaborator or invitation the config does not list | One DELETE, as today | [G3-AC2](change-design.md#g3-ac2) |
| <a id="p-b-15"></a>P-B-15 | Collaborators on active repos | Synced as today: the existing collaborators tests pass unchanged | [G3-AC3](change-design.md#g3-ac3) |
| <a id="p-b-16"></a>P-B-16 | TOMTOM.md | Its patch set lists the cuts | [G7-AC4](change-design.md#g7-ac4), in part |

**Which listed teams a sync may delete.** The leaves are behaviours [P-B-4](#p-b-4) to [P-B-6](#p-b-6): <a id="p-b-4"></a><a id="p-b-5"></a><a id="p-b-6"></a>a listed team outside the config loses its grant only when it has one on the repo, and a check that fails leaves the DELETE as it is today. They prove [G1-AC4](change-design.md#g1-ac4) and [G1-AC6](change-design.md#g1-ac6).

```mermaid
flowchart TD
    t0(["Teams.find(): a team the repo's team list shows, after the security-manager filter"])
    t0 --> q1{"in the config?"}
    q1 -- "yes" --> same["compared as today"]
    q1 -- "no" --> q2{"run walks the listing and the team's grant list is readable?"}
    q2 -- "yes" --> B4["P-B-4: the grant list decides<br/>repo listed: one DELETE; not listed: dropped, no DELETE<br/>G1-AC4"]
    q2 -- "no" --> q3{"GET /orgs/{org}/teams/{slug}/repos/{o}/{r}"}
    q3 -- "204 or 404" --> B5["P-B-5: 204: one DELETE; 404: dropped, no DELETE<br/>G1-AC4, G1-AC6"]
    q3 -- "any other answer" --> B6["P-B-6: kept, so the DELETE goes ahead as today<br/>G1-AC6"]
```

**What the quota guard decides.** The leaves are behaviours [P-B-17](#p-b-17) to [P-B-21](#p-b-21): <a id="p-b-17"></a><a id="p-b-18"></a><a id="p-b-19"></a><a id="p-b-20"></a><a id="p-b-21"></a>a paced run starts nothing while its reading is below the floor, and starts nothing without a reading. They prove [G4-AC1](change-design.md#g4-ac1), [G4-AC2](change-design.md#g4-ac2), [G4-AC3](change-design.md#g4-ac3), [G4-AC5](change-design.md#g4-ac5), [G4-AC6](change-design.md#g4-ac6) and [G4-AC9](change-design.md#g4-ac9).

```mermaid
flowchart TD
    g0(["paced run: once before its config load, then before each repo"])
    g0 --> q1{"a core reading whose reset is still ahead?"}
    q1 -- "yes" --> q2{"lowest remaining at or above the floor?"}
    q2 -- "yes" --> B17["P-B-17: returns at once, no request of its own<br/>G4-AC3"]
    q2 -- "no" --> B18["P-B-18: QUOTA_PAUSE; no new repo until the reset plus 5 s; repos in flight finish<br/>G4-AC1"]
    B18 --> B19["P-B-19: then GET /rate_limit: at or above the floor, QUOTA_RESUME and go; below it, wait for the next reset<br/>G4-AC2"]
    q1 -- "no" --> q3{"GET /rate_limit, retries off, answers?"}
    q3 -- "yes" --> B20["P-B-20: that reading decides, as above<br/>G4-AC3, G4-AC5, G4-AC9"]
    q3 -- "no" --> B21["P-B-21: QUOTA_UNKNOWN; no repo starts; retry every 60 s<br/>G4-AC6"]
```

**Pacing and check runs.**

| P-B-ID | Situation | Result | Proves |
|---|---|---|---|
| <a id="p-b-22"></a>P-B-22 | Responses alternate `remaining` 12,000 (reset in 50 min) and 4,000 (reset in 10 min) | The guard uses 4,000 and pauses until the earlier reset | [G4-AC4](change-design.md#g4-ac4) |
| <a id="p-b-23"></a>P-B-23 | A response without `x-ratelimit-resource`; a `search` response; a response to a path under `/app/` | The first counts as core; the other two leave the reading alone | [G4-AC10](change-design.md#g4-ac10) |
| <a id="p-b-24"></a>P-B-24 | A paced run starts, pauses and resumes | `QUOTA_GUARD floor=<f> remaining=<n> reset=<iso>` before the first repo, from a real reading; `QUOTA_PAUSE remaining=<n> floor=<f> resume_at=<iso>`; `QUOTA_RESUME waited_s=<s> remaining=<n>` | [G4-AC7](change-design.md#g4-ac7) |
| <a id="p-b-25"></a>P-B-25 | Every response and `/rate_limit` report 4,999 with a reset 60 s ahead, and the run is a CRON tick, a `full-sync.js` run, a `settings.yml` push, an org-level `repository_ruleset` event or a `settings.yml` PR dry run | No repo request before the reset | [G4-AC8](change-design.md#g4-ac8) |
| <a id="p-b-26"></a>P-B-26 | The same readings, and the run is a per-repo webhook sync, a suborg or repo-file push, or the dry run of a PR that changes only a suborg file | The first repo request goes out at once | [G4-AC8](change-design.md#g4-ac8) |
| <a id="p-b-27"></a>P-B-27 | A paced PR dry run | Before its first repo request, its check run says that the run is paced to keep quota for webhooks and can take several hours | [G4-AC11](change-design.md#g4-ac11) |
| <a id="p-b-28"></a>P-B-28 | A scheduled run; the full sync of an org-level `repository_ruleset` event | No POST check-runs and no GET commits | [G5-AC5](change-design.md#g5-ac5) |
| <a id="p-b-29"></a>P-B-29 | A push-triggered run whose payload has `after` = sha1 | Its check run has `head_sha` sha1; no commits listing | [G5-AC6](change-design.md#g5-ac6) |
| <a id="p-b-30"></a>P-B-30 | Any other run, e.g. a `repository.edited` sync | Lists commits and posts on the newest one, as today | [G5-AC7](change-design.md#g5-ac7) |
| <a id="p-b-31"></a>P-B-31 | TOMTOM.md | `SS_QUOTA_FLOOR` among the knobs; `QUOTA_GUARD`, `QUOTA_PAUSE`, `QUOTA_RESUME` and `QUOTA_UNKNOWN` among the markers | [G7-AC4](change-design.md#g7-ac4), in part |

**What the branch check decides.** The leaves are behaviours [P-B-32](#p-b-32) to [P-B-38](#p-b-38): <a id="p-b-32"></a><a id="p-b-33"></a><a id="p-b-34"></a><a id="p-b-35"></a><a id="p-b-36"></a><a id="p-b-37"></a><a id="p-b-38"></a>a run that writes never applies a config it knows is stale, and a dry run stops once a newer push has its own. A dry run's branch is its PR's head branch, never the default branch. They prove [G8-AC1](change-design.md#g8-ac1)–[G8-AC4](change-design.md#g8-ac4) and [G9-AC1](change-design.md#g9-ac1)–[G9-AC3](change-design.md#g9-ac3).

```mermaid
flowchart TD
    b0(["before each repo, after the quota guard"])
    b0 --> q1{"run walks the listing, and is not a scheduled NOP run?"}
    q1 -- "no" --> B32["P-B-32: no branch check<br/>G8-AC4"]
    q1 -- "yes" --> q2{"GET the branch's git ref with If-None-Match, at most once a minute"}
    q2 -- "304, unchanged" --> B33["P-B-33: the next repo starts, no config read<br/>G8-AC2, G9-AC2"]
    q2 -- "fails; for a dry run, anything but 404" --> B34["P-B-34: the next repo starts with the current config<br/>G8-AC3, G9-AC3"]
    q2 -- "moved, run writes" --> q3{"reload settings.yml, suborg and repo files"}
    q3 -- "ok" --> B35["P-B-35: CONFIG_RELOAD from= to=; repos started after it use the new head<br/>G8-AC1"]
    q3 -- "fails" --> B36["P-B-36: CONFIG_RELOAD_FAILED; no repo starts; retry every 60 s<br/>G8-AC3"]
    q2 -- "moved past the check run's commit, dry run" --> B37["P-B-37: stop; check run cancelled, naming the newer commit; no PR comment; DRY_RUN_SUPERSEDED<br/>G9-AC1"]
    q2 -- "404, dry run" --> B38["P-B-38: stop the same way, head=deleted<br/>G9-AC3"]
```

| P-B-ID | Situation | Result | Proves |
|---|---|---|---|
| <a id="p-b-39"></a>P-B-39 | The suborg directory read fails with anything but 404, in any sync that loads suborg files | The config load fails: a run that writes starts no repo (a reloading run waits, [P-B-36](#p-b-36)), and a NOP run gets an ERROR row. A 404 still means no suborg files | [G5-AC9](change-design.md#g5-ac9), with [P-B-44](#p-b-44) for `complete=false` |
| <a id="p-b-40"></a>P-B-40 | TOMTOM.md | `CONFIG_RELOAD`, `CONFIG_RELOAD_FAILED` and `DRY_RUN_SUPERSEDED` among the markers | [G7-AC4](change-design.md#g7-ac4), in part |

**The nightly run and its report.**

| P-B-ID | Situation | Result | Proves |
|---|---|---|---|
| <a id="p-b-41"></a>P-B-41 | `helm template` of the dev chart with `fullSync.enabled: true`, and with it false | One CronJob with everything [G5-AC1](change-design.md#g5-ac1) lists: schedule and time zone, `Forbid`, the three deadlines and limits, `node full-sync.js`, the Deployment's image, secret, env map and deployment-config file, the env overrides, `do-not-disrupt`, resources and heap; also the Deployment's pod and container security contexts, `/tmp` volume, service account with its workload-identity label, labels and `extraEnv`. None when false | [G5-AC1](change-design.md#g5-ac1) |
| <a id="p-b-42"></a>P-B-42 | `fullSync.suspend: true`, and the key absent | Named `safe-settings-full-sync`; `spec.suspend` true, and false | [G7-AC1](change-design.md#g7-ac1) |
| <a id="p-b-43"></a>P-B-43 | The built image | `require.resolve('/opt/safe-settings/full-sync.js')` succeeds in it | [G5-AC2](change-design.md#g5-ac2) |
| <a id="p-b-44"></a>P-B-44 | A `full-sync.js` run whose listing answers 404; whose settings.yml read answers 403, in apply and NOP mode; where one repo's PUT answers 422; with `CRON="* * * * *"` set | Exit 1; exit 1; exit 0 with `errors=1`; the process still exits. Complete means the lookup, the config load (in NOP mode, no ERROR row from it) and the listing succeeded and every listed repo was visited | [G5-AC3](change-design.md#g5-ac3) |
| <a id="p-b-45"></a>P-B-45 | A `full-sync.js` run completes, fails, gets SIGTERM mid-run, or hits an unhandled error at startup | One `FULL_SYNC_DONE nop= complete= repos=<visited>/<listed> errors= paused_s= duration_s=` line, then exit 0 only when complete. `errors=` counts distinct repo and plugin pairs, and a failure outside the plugins counts under the failing repo's name. A full sync's `RECONCILE_DONE` gains `repos=` | [G5-AC4](change-design.md#g5-ac4) |
| <a id="p-b-46"></a>P-B-46 | A scheduled NOP run (`FULL_SYNC_NOP=true`) | No check-run or comment request. Before the dedupe, one `NOP_CHANGE plugin= repo= method= endpoint=` line per row that names an endpoint. The rows that disable alerts or security updates, archive or unarchive, or rename the default branch name their repo and endpoint | [G5-AC8](change-design.md#g5-ac8) |
| <a id="p-b-47"></a>P-B-47 | The dev values file | The comment above `CRON` and the `fullSync` block's comments say what [G7-AC2](change-design.md#g7-ac2) lists | [G7-AC2](change-design.md#g7-ac2) |
| <a id="p-b-48"></a>P-B-48 | The deployment repo's docs | OPERATIONS.md lists the CronJob next to `CRON`, has a "Nightly full sync" section (last outcome, manual run, NOP, pause, what an incomplete run looks like) and the measured full-sync cost; README names the section | [G7-AC3](change-design.md#g7-ac3) |
| <a id="p-b-49"></a>P-B-49 | TOMTOM.md and the header of `full-sync.js` | `FULL_SYNC_DONE`, `NOP_CHANGE` and `repos=` among the markers; both say that `CRON` runs in every replica, so several replicas run `full-sync.js` once from a scheduler | [G7-AC4](change-design.md#g7-ac4), in part |

**Checks on dev.** These need the user's access: a release, an Argo CD Sync, the team's Loki guide.

| P-B-ID | Situation | Result | Proves |
|---|---|---|---|
| <a id="p-b-50"></a>P-B-50 | One dev pod's hourly tick after the cuts reach dev | At most 750 charged requests and 30 writes (1,381 and 426 on 2026-11-23) | [G6-AC1](change-design.md#g6-ac1) |
| <a id="p-b-51"></a>P-B-51 | That tick per endpoint against `tickmodel.py` with the dev inputs, `--warm-config --scheduled` (708 and 17) | Within 5% overall; a row off by more than 5% or 2 calls gets its per-repo count corrected; the corrected model gives at most 40,000 for one prod night | [G6-AC3](change-design.md#g6-ac3) |
| <a id="p-b-52"></a>P-B-52 | On dev, an admin PR that changes `settings.yml` gets a second push two minutes after it opens | The first commit's check run ends `cancelled`; the second's completes | [G9-AC1](change-design.md#g9-ac1), its dev part |
| <a id="p-b-53"></a>P-B-53 | A dev CronJob run with `fullSync.quotaFloor` above dev's remaining quota, started with the guide's manual-run command | At least one `QUOTA_PAUSE`, then `QUOTA_RESUME`; `FULL_SYNC_DONE nop=false complete=true repos=<n>/<n>`; the Job completes; the guide's commands read the outcome | [G6-AC2](change-design.md#g6-ac2), [G7-AC3](change-design.md#g7-ac3) |

### Test strategy

| Level | What it proves | Behaviours |
|---|---|---|
| Unit, plugin: a real client on nock, one repo | A plugin's requests and rows for one repo | [P-B-1](#p-b-1)–[P-B-3](#p-b-3), [P-B-5](#p-b-5), [P-B-6](#p-b-6), [P-B-15](#p-b-15) |
| Unit, whole run: the real `Settings` on nock, `nock.disableNetConnect()` | Every request of a run, counted, and its NOP rows | [P-B-4](#p-b-4), [P-B-7](#p-b-7)–[P-B-14](#p-b-14), [P-B-39](#p-b-39) |
| Unit, guard: nock and fake timers | Pauses, resumes, readings, log lines | [P-B-17](#p-b-17)–[P-B-24](#p-b-24) |
| Unit, entry point: index.js on the fake robot, the real `Settings`, nock, fake timers | Which runs are paced, the start check, which branch they follow, where check runs go | the start check of [P-B-17](#p-b-17) and [P-B-20](#p-b-20), [P-B-25](#p-b-25)–[P-B-30](#p-b-30), [P-B-32](#p-b-32)–[P-B-38](#p-b-38) |
| Unit, process: `full-sync.js` with an injected exit | Completion, exit code, end line, `NOP_CHANGE` lines | [P-B-44](#p-b-44)–[P-B-46](#p-b-46) |
| Static check: `helm template`, `docker build` | The CronJob as rendered; the image's contents | [P-B-41](#p-b-41)–[P-B-43](#p-b-43) |
| Review against the acceptance criterion's list | Docs and comments | [P-B-16](#p-b-16), [P-B-31](#p-b-31), [P-B-40](#p-b-40), [P-B-47](#p-b-47)–[P-B-49](#p-b-49) |
| Dev check, with the user's access | Real request counts, a drift put back, a real superseded dry run, a real CronJob run | [P-B-50](#p-b-50)–[P-B-53](#p-b-53); [P-B-2](#p-b-2) and [P-B-3](#p-b-3) once more, on a dev repo drifted by hand |

**Where:** `test/unit/lib/plugins/{branches,repository,teams}.test.js` (`collaborators.test.js` runs unchanged), `test/unit/lib/settings-cuts.test.js`, `test/unit/lib/quotaGuard.test.js`, `test/unit/index-paced.test.js`, `test/unit/index-branch.test.js`, `test/unit/full-sync.test.js`, with helpers in `test/unit/helpers/`. Each test's name starts with its behaviour ID (`P-B-3: …`), so `npx jest <file> -t 'P-B-3:'` selects it. CI runs `npm run test:unit:ci` on Node 18 and 20 and nothing else; whole-repo lint is already red on main (146 problems), so only new files are linted, with `npx standard <files>`.

**Test command:** `npm run test:unit`

## Slice Status

| Slice | Name | Delivers | Seams | Behaviours | Status |
|-------|------|----------|-------|------------|--------|
| 1 | Stop writes that change nothing | Syncs stop writes that change nothing and read each repo once; one dev tick drops to at most 750 requests ([G1](change-design.md#g1), [G2](change-design.md#g2), [G3](change-design.md#g3), [G6-AC1](change-design.md#g6-ac1), [G6-AC3](change-design.md#g6-ac3)) | `lib/runCache.js`; the plugins diffable, branches, repository, teams, collaborators, archive and labels; settings.js archived collaborators mode, listing mark and NOP path without a check run; `test/unit/helpers/github.js`; a TOMTOM.md row | [P-B-1](#p-b-1)–[P-B-16](#p-b-16), [P-B-50](#p-b-50), [P-B-51](#p-b-51) | done |
| 2 | Paced org-wide runs | Org-wide runs wait at the 5,000 floor, so webhooks keep their share, and their check runs go on the commit that started them, or nowhere ([G4](change-design.md#g4), [G5-AC5](change-design.md#g5-ac5)–[G5-AC7](change-design.md#g5-ac7)) | `lib/quotaGuard.js`; env.js; index.js guard, start check, check-run target and paced note; full-sync.js's paced call; settings.js guard per repo and check-run placement; `test/unit/helpers/robot.js` and the fake GitHub's rate-limit headers; TOMTOM.md knob and markers | [P-B-17](#p-b-17)–[P-B-31](#p-b-31) | done |
| 3 | Long runs follow their branch | A long run that writes picks up config merges, a superseded PR dry run stops, and a failed suborg directory read stops the run ([G8](change-design.md#g8), [G9](change-design.md#g9), [G5-AC9](change-design.md#g5-ac9)) | `Settings.BranchHead`; index.js branch baseline and reload loader; settings.js branch check, reload or stop, loadConfigMap; TOMTOM.md markers | [P-B-32](#p-b-32)–[P-B-40](#p-b-40), [P-B-52](#p-b-52) | unplanned |
| 4 | Nightly CronJob on dev | Dev runs one paced full sync a night as `safe-settings-full-sync`, which reports whether it reached every repo, and the docs say how to check, start and pause it ([G5-AC1](change-design.md#g5-ac1)–[G5-AC4](change-design.md#g5-ac4), [G5-AC8](change-design.md#g5-ac8), [G6-AC2](change-design.md#g6-ac2), [G7](change-design.md#g7)) | `full-sync.js` report and exit; Dockerfile; nopcommand.js; settings.js listed/visited, lookup, config and listing flags, complete flag, `repos=`, `NOP_CHANGE`, per-repo error rows; the archive and rename NOP rows; the dev chart's `cronjob.yaml` and values; OPERATIONS.md and README; TOMTOM.md markers and CRON note | [P-B-41](#p-b-41)–[P-B-49](#p-b-49), [P-B-53](#p-b-53) | unplanned |

Slice 1 is worth merging alone: every sync, webhook or scheduled, drops about half its requests and nearly all its needless writes, though an org-wide run can still use up the quota. Slice 2 keeps org-wide runs inside the quota; until slice 3 lands, a run that takes hours applies the config it started with, and a superseded dry run runs to its end. Slice 3 makes long runs follow their branch, with nothing scheduled yet. Slice 4 adds the nightly dev run and its report; prod stays as it is, since enabling the run there is a later change.

## Slice 1: Stop writes that change nothing

**Delivers:** every sync stops rewriting protection and Dependabot alerts that already match, stops team DELETEs that remove nothing and collaborator writes on archived repos, and reads each repo and the security managers once; one dev tick drops from 1,381 requests and 426 writes to at most 750 and 30.

1. Add `test/unit/helpers/github.js` with a passing seam test (nock answers ProbotOctokit, `hook.after` sees the rate-limit headers), push it to [tomtom-forks/safe-settings#29](https://github.com/tomtom-forks/safe-settings/pull/29) and see CI pass on Node 18 and 20, an early probe of the test seam (leaves the machine) · verify: `test -f test/unit/helpers/github.js && [ "$(gh pr view 29 -R tomtom-forks/safe-settings --json headRefOid --jq .headRefOid)" = "$(git rev-parse HEAD)" ] && gh pr checks 29 -R tomtom-forks/safe-settings`

   ```text
   $ test -f test/unit/helpers/github.js && [ "$(gh pr view 29 -R tomtom-forks/safe-settings --json headRefOid --jq .headRefOid)" = "$(git rev-parse HEAD)" ] && gh pr checks 29 -R tomtom-forks/safe-settings
   # re-run after the row 10 fix, HEAD b836930 = PR #29 head; the task's own push, d8e6f55, passed in run 45384547584
   test (18)	pass	26s	https://github.com/tomtom-forks/safe-settings/actions/runs/46478104170/job/142057664228
   test (20)	pass	27s	https://github.com/tomtom-forks/safe-settings/actions/runs/46478104170/job/142057663672
   exit=0
   ```

2. Add failing plugin tests, covering [P-B-1](#p-b-1)–[P-B-3](#p-b-3), [P-B-5](#p-b-5), [P-B-6](#p-b-6) · verify: `[ "$(npx jest test/unit/lib/plugins -t 'P-B-[12356]:' --verbose 2>&1 | grep -oE '✕ P-B-[12356]:' | sort -u | grep -c .)" -eq 5 ]`

   ```text
   $ [ "$(npx jest test/unit/lib/plugins -t 'P-B-[12356]:' --verbose 2>&1 | grep -oE '✕ P-B-[12356]:' | sort -u | grep -c .)" -eq 5 ]
   # run on a git archive of 3e92731, the commit that added these failing tests
   failing-ids=5
   exit=0
   ```

3. Add `test/unit/lib/settings-cuts.test.js` with failing whole-run tests, covering [P-B-4](#p-b-4), [P-B-7](#p-b-7)–[P-B-14](#p-b-14) · verify: `[ "$(npx jest test/unit/lib/settings-cuts.test.js -t 'P-B-([4789]|1[0-4]):' --verbose 2>&1 | grep -oE '✕ P-B-([4789]|1[0-4]):' | sort -u | grep -c .)" -eq 9 ]`

   ```text
   $ [ "$(npx jest test/unit/lib/settings-cuts.test.js -t 'P-B-([4789]|1[0-4]):' --verbose 2>&1 | grep -oE '✕ P-B-([4789]|1[0-4]):' | sort -u | grep -c .)" -eq 9 ]
   # run on a git archive of a0534f7, the commit that added these failing tests
   failing-ids=9
   exit=0
   ```

4. Flatten the four protection flags in `reformatAndReturnBranchProtection()`, covering [P-B-1](#p-b-1), [P-B-2](#p-b-2) · verify: `npx jest test/unit/lib/plugins/branches.test.js -t 'P-B-[12]:'`

   ```text
   $ npx jest test/unit/lib/plugins/branches.test.js -t 'P-B-[12]:'
   # re-run after the row 10 fix (b836930)
   Tests:       12 skipped, 7 passed, 19 total
   exit=0
   ```

5. Read the alert state before writing it, covering [P-B-3](#p-b-3) · verify: `npx jest test/unit/lib/plugins/repository.test.js -t 'P-B-3:'`

   ```text
   $ npx jest test/unit/lib/plugins/repository.test.js -t 'P-B-3:'
   Tests:       3 skipped, 6 passed, 9 total
   exit=0
   ```

6. Add `lib/runCache.js` with the repo entry, read by the archive check and the repository, branches and labels plugins and updated after a PATCH or rename, covering [P-B-10](#p-b-10), [P-B-12](#p-b-12) · verify: `npx jest test/unit/lib/settings-cuts.test.js -t 'P-B-1[02]:'`

   ```text
   $ npx jest test/unit/lib/settings-cuts.test.js -t 'P-B-1[02]:'
   Tests:       23 skipped, 4 passed, 27 total
   exit=0
   ```

7. Add the security-manager and team-grant entries, the listing mark in `eachRepositoryRepos` and the grant check in `Teams.find()`, covering [P-B-4](#p-b-4)–[P-B-8](#p-b-8), [P-B-11](#p-b-11) · verify: `npx jest test/unit/lib/plugins/teams.test.js -t 'P-B-[56]:' && npx jest test/unit/lib/settings-cuts.test.js -t 'P-B-([478]|11):'`

   ```text
   $ npx jest test/unit/lib/plugins/teams.test.js -t 'P-B-[56]:' && npx jest test/unit/lib/settings-cuts.test.js -t 'P-B-([478]|11):'
   Tests:       1 skipped, 3 passed, 4 total
   Tests:       18 skipped, 9 passed, 27 total
   exit=0
   ```

8. Make the Diffable and Repository NOP paths wait for their pending calls, fix the two disable rows' arguments, and end a NOP run without `payload.check_run` before the PR comment and check-run update, covering [P-B-9](#p-b-9) · verify: `npx jest test/unit/lib/settings-cuts.test.js -t 'P-B-9:'`

   ```text
   $ npx jest test/unit/lib/settings-cuts.test.js -t 'P-B-9:'
   Tests:       17 skipped, 10 passed, 27 total
   exit=0
   ```

9. Add the removals-only collaborators mode and use it in `syncArchivedRepo`, covering [P-B-13](#p-b-13)–[P-B-15](#p-b-15) · verify: `npx jest test/unit/lib/settings-cuts.test.js -t 'P-B-1[34]:' && npx jest test/unit/lib/plugins/collaborators.test.js && git diff --exit-code origin/main -- test/unit/lib/plugins/collaborators.test.js`

   ```text
   $ npx jest test/unit/lib/settings-cuts.test.js -t 'P-B-1[34]:' && npx jest test/unit/lib/plugins/collaborators.test.js && git diff --exit-code origin/main -- test/unit/lib/plugins/collaborators.test.js
   Tests:       24 skipped, 3 passed, 27 total
   Tests:       12 passed, 12 total
   exit=0   # collaborators.test.js unchanged against origin/main
   ```

10. Add the cuts to TOMTOM.md's patch set, covering [P-B-16](#p-b-16) · verify: `grep -q 'runCache' TOMTOM.md`

   ```text
   $ grep -q 'runCache' TOMTOM.md && grep -c 'runCache' TOMTOM.md
   2
   exit=0
   ```

11. Run the slice's local checks · verify: `npm run test:unit && npx standard lib/runCache.js test/unit/helpers/github.js test/unit/lib/settings-cuts.test.js`

   ```text
   $ npm run test:unit && npx standard lib/runCache.js test/unit/helpers/github.js test/unit/lib/settings-cuts.test.js
   # re-run after the row 10 fix (b836930)
   Test Suites: 1 skipped, 21 passed, 21 of 22 total
   Tests:       11 skipped, 206 passed, 217 total
   exit=0   # standard clean
   ```

12. Push the slice to [tomtom-forks/safe-settings#29](https://github.com/tomtom-forks/safe-settings/pull/29) and see CI pass on Node 18 and 20 (leaves the machine) · verify: `[ "$(gh pr view 29 -R tomtom-forks/safe-settings --json headRefOid --jq .headRefOid)" = "$(git rev-parse HEAD)" ] && gh pr checks 29 -R tomtom-forks/safe-settings`

   ```text
   $ [ "$(gh pr view 29 -R tomtom-forks/safe-settings --json headRefOid --jq .headRefOid)" = "$(git rev-parse HEAD)" ] && gh pr checks 29 -R tomtom-forks/safe-settings
   # re-run after the row 10 fix, HEAD b836930 = PR #29 head
   test (18)	pass	26s	https://github.com/tomtom-forks/safe-settings/actions/runs/46478104170/job/142057664228
   test (20)	pass	27s	https://github.com/tomtom-forks/safe-settings/actions/runs/46478104170/job/142057663672
   exit=0
   ```

13. Tag the PR head `2.1.18-tomtom-rc.10-pre.2`, a dev pre-release as `rc.9-pre.1` was (`rc.10-pre.1` came first and still rewrote 12 branches, [deviation row 10](#implementation-deviations)), then build and lock its image with the deployment repo's OPERATIONS.md §3 and record the digest in plan.md (needs the user: signed tag, registry login) · verify: `git fetch -q origin --tags && git diff --quiet 2.1.18-tomtom-rc.10-pre.2 HEAD -- index.js lib && grep -qE 'rc\.10-pre\.2.*sha256:[0-9a-f]{12}' docs/sdlc/changes/2026-11-23-cron-sync-quota/plan.md`

   ```text
   $ git fetch -q origin --tags && git diff --quiet 2.1.18-tomtom-rc.10-pre.1 HEAD -- index.js lib && grep -qE 'rc\.10-pre\.1.*sha256:[0-9a-f]{12}' docs/sdlc/changes/2026-11-23-cron-sync-quota/plan.md
   # first run, before deviation row 10: SSH-signed tag on c22ab44 = PR #29 head; image built 2026-11-27 with TOMTOM.md §6's build-image.sh (OPERATIONS.md §3 block)
   2.1.18-tomtom-rc.10-pre.1 sha256:e54d6081c9212097fe5a1c9a7cb742139184ea2cec3ba9b98280cab19a3cbab2 locked: write=False delete=False read=True
   exit=0
   ```

   ```text
   $ git fetch -q origin --tags && git diff --quiet 2.1.18-tomtom-rc.10-pre.2 HEAD -- index.js lib && grep -qE 'rc\.10-pre\.2.*sha256:[0-9a-f]{12}' docs/sdlc/changes/2026-11-23-cron-sync-quota/plan.md
   # SSH-signed tag on c4d21cc = PR #29 head at the time; image built 2026-11-30 from a clean checkout of the tag with TOMTOM.md §6's build-image.sh (OPERATIONS.md §3 block)
   2.1.18-tomtom-rc.10-pre.2 sha256:2b256865eb2eb9127560562566f7782cea0c301e82d0a3074f4fe9e255d1bea9 locked: write=False delete=False read=True
   exit=0
   ```

14. Roll dev to that image: a deployment-repo PR with `image.tag` and the §4 row, merged, then Argo CD Refresh, an APP DIFF of only the image, and Sync (needs the user: merge, Argo CD, and the dev kubeconfig and namespace from the guide's verify block as `KUBECONFIG` and `NS`) · verify: `kubectl -n "$NS" rollout status deploy/safe-settings-deployment --timeout=5m && kubectl -n "$NS" get deploy/safe-settings-deployment -o jsonpath='{.spec.template.spec.containers[0].image}' | grep -q ':2.1.18-tomtom-rc.10-pre.2$'`

   ```text
   $ kubectl -n "$NS" rollout status deploy/safe-settings-deployment --timeout=5m && kubectl -n "$NS" get deploy/safe-settings-deployment -o jsonpath='{.spec.template.spec.containers[0].image}' | grep -q ':2.1.18-tomtom-rc.10-pre.1$'
   # first run, before deviation row 10: deployment PR merged 2026-11-30 15:53Z, synced ~16:21Z; pods 7fzhg and px92z started 16:21:42Z and 16:21:54Z
   deployment "safe-settings-deployment" successfully rolled out
   2/2 pods Ready, tag 2.1.18-tomtom-rc.10-pre.1, imageID sha256:e54d6081c921…
   ExternalSecret Ready=True
   exit=0
   ```

   ```text
   $ kubectl -n "$NS" rollout status deploy/safe-settings-deployment --timeout=5m && kubectl -n "$NS" get deploy/safe-settings-deployment -o jsonpath='{.spec.template.spec.containers[0].image}' | grep -q ':2.1.18-tomtom-rc.10-pre.2$'
   # deployment PR merged 2026-11-30 18:19Z, synced ~18:20Z; pods q6cch and bmlp6 started 18:20:29Z and 18:20:40Z
   deployment "safe-settings-deployment" successfully rolled out
   2/2 pods Ready, tag 2.1.18-tomtom-rc.10-pre.2, imageID sha256:2b256865eb2e…
   ExternalSecret Ready=True
   exit=0
   ```

15. Count one dev pod's next hourly tick per endpoint with the team's Loki guide, and record `Dev tick after slice 1: charged=<n> writes=<n>` and its table in plan.md, covering [P-B-50](#p-b-50) (needs the user's Loki access) · verify: `grep -oE 'Dev tick after slice 1: charged=[0-9]+ writes=[0-9]+' docs/sdlc/changes/2026-11-23-cron-sync-quota/plan.md | awk -F'[= ]' '{ok = ($7 <= 750 && $9 <= 30)} END {exit !ok}'`

   ```text
   $ grep -oE 'Dev tick after slice 1: charged=[0-9]+ writes=[0-9]+' docs/sdlc/changes/2026-11-23-cron-sync-quota/plan.md | awk -F'[= ]' '{ok = ($7 <= 750 && $9 <= 30)} END {exit !ok}'
   # rc.10-pre.2, pod xl829, 21:00Z tick: its second since it started at 19:12Z (config files 304=19); RECONCILE_DONE errors=12 archived_skipped=48 at 21:01:17Z; no other run in the window; pod 6swnn the same
   Dev tick after slice 1: charged=724 writes=27
   Cold first tick (pods xl829 and 6swnn, 20:00Z): charged=743 writes=27
   # rc.10-pre.1, before deviation row 10: cold first tick 17:00Z 753/37 on both pods; warm 18:00Z 734/37 on pod px92z
   # dev pods were evicted about every 40 minutes on 2026-11-30 (Karpenter, Underutilized), so most ticks were a pod's first, cold one
   exit=0
   ```

   | Endpoint | rc.9, 2026-11-27 18:00Z | rc.10-pre.1, 11-30 18:00Z | after slice 1: rc.10-pre.2, 11-30 21:00Z | model, dev, after |
   |---|---:|---:|---:|---:|
   | GET `installation/repositories` | 3 | 3 | 3 | 3 |
   | GET admin `settings.yml`, two dirs, tree | 4 | 4 | 4 | 4 |
   | GET admin suborg and repo files (charged when 200) | 0 | 0 | 0 | 0 |
   | GET `orgs/O/rulesets` (+ `/ID`) | 8 | 8 | 8 | 8 |
   | GET `repos/O/R` | 492 | 162 | 162 | 160 |
   | GET `…/branches/B/protection` | 162 | 162 | 162 | 160 |
   | PUT `…/branches/B/protection` | 162 | 19 | 9 | 9 (was 0) |
   | GET `…/vulnerability-alerts` | 0 | 162 | 162 | 160 |
   | PUT `…/vulnerability-alerts` | 162 | 0 | 0 | 0 |
   | GET repo teams (+ extra pages) | 125 | 125 | 125 | 125 |
   | GET `orgs/O/security-managers` | 100 | 1 | 1 | 1 |
   | GET team grant list | 0 | 1 | 1 | 2 |
   | DELETE team grant | 88 | 0 | 0 | 0 |
   | GET team + PUT team grant (`pp-ssu`) | 24 | 24 | 24 | 24 |
   | GET autolinks, topics, labels | 38 | 38 | 38 | 38 |
   | GET collaborators, invitations, memberships | 4 | 4 | 4 | 4 |
   | repo rulesets: reads + writes (422) | 15 | 15 | 15 | 15 |
   | environments | 4 | 4 | 4 | 4 |
   | check run: GET commits + POST | 2 | 2 | 2 | 0 (2 until slice 2) |
   | **Charged / writes** | **1,393 / 430** | **734 / 37** | **724 / 27** | **717 / 26** (+2 / +1 for the check run until slice 2) |

   The 27 writes are 12 `pp-ssu` team PUTs, 7 protection PUTs to branches GitHub cannot protect (404), 2 protection PUTs to configs that list an app GitHub does not keep (`dx-rc-gha-whitelist` on `admin` and `dx-rc-jedrys-app-test`), 5 ruleset writes that answer 422, and the check run's POST. They recur every tick, and none of them is a write slice 1 meant to remove. A tick now takes about 1 min 20 s instead of 7 min 15 s.

16. Compare that tick per endpoint with the model's dev rows (708 and 17, plus the check run's 2 calls until slice 2), correct each row off by more than 5% or 2 calls, and record `Dev tick vs model: measured <charged>/<writes>, model 708/17, <k> rows corrected, prod night <the corrected model's prod total, as printed>.` with the table in plan.md, covering [P-B-51](#p-b-51) · verify: `cd docs/sdlc/changes/2026-11-23-cron-sync-quota && P=$(python3 analysis/tickmodel.py analysis/inputs/coverage-prod.json analysis/inputs/rates-prod.json --scheduled | grep -oE 'charged [0-9,]+' | tail -1 | cut -d' ' -f2) && grep -qE "Dev tick vs model: measured [0-9]+/[0-9]+, .*prod night $P\." plan.md && [ "$(printf '%s' "$P" | tr -d ,)" -le 40000 ]`

   ```text
   $ cd docs/sdlc/changes/2026-11-23-cron-sync-quota && P=$(python3 analysis/tickmodel.py analysis/inputs/coverage-prod.json analysis/inputs/rates-prod.json --scheduled | grep -oE 'charged [0-9,]+' | tail -1 | cut -d' ' -f2) && grep -qE "Dev tick vs model: measured [0-9]+/[0-9]+, .*prod night $P\." plan.md && [ "$(printf '%s' "$P" | tr -d ,)" -le 40000 ]
   Dev tick vs model: measured 724/27, model 708/17, 1 row corrected, prod night 38,957.
   # overall: 724 against the model's 710 with the check run's 2 calls, +2.0%; writes 27 against 18
   # corrected: PUT protection, 0 -> 9 (rates-dev.json real_prot_put): 7 branches GitHub cannot protect and 2 configs that list an app GitHub does not keep; the corrected dev model gives 717/26, or 719/27 with the check run, 5 calls under the tick
   # within 5% or 2 calls: GET repo, protection and vulnerability-alerts 162 against 160 each (the org has 162 active repos, coverage-dev.json 160); team grant list 1 against 2
   # prod: rates-prod.json real_prot_put 1,670, an upper bound (its sources entry), so one night is 38,957 instead of 37,287
   exit=0
   ```

17. Between two ticks, turn Dependabot alerts off and flip one of [P-B-1](#p-b-1)'s four flags by hand on a dev repo whose config sets both; the next tick puts both back with one write each per pod, recorded in plan.md as `Drift put back on <owner>/<repo>: alerts writes=<n>, protection writes=<n>`, covering [P-B-2](#p-b-2), [P-B-3](#p-b-3) (needs the user: two writes in the dev org) · verify: `R=$(grep -oE 'Drift put back on [A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+' docs/sdlc/changes/2026-11-23-cron-sync-quota/plan.md | head -1 | awk '{print $NF}') && [ -n "$R" ] && gh api "repos/$R/vulnerability-alerts" --silent`

   ```text
   $ R=$(grep -oE 'Drift put back on [A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+' docs/sdlc/changes/2026-11-23-cron-sync-quota/plan.md | head -1 | awk '{print $NF}') && [ -n "$R" ] && gh api "repos/$R/vulnerability-alerts" --silent
   Drift put back on tomtomsptesting/ss899-envprobe: alerts writes=2, protection writes=1
   # protection: allow_force_pushes set to true by hand at 18:10:32Z (rc.10-pre.1); the branch_protection_rule webhook sync ("Branch Protection edited by a Human") put it back at 18:10:39Z with one PUT on one pod and no other write to the repo; read false at 18:12:46Z
   # alerts: turned off by hand at 18:12:57Z; still off at 18:15:05Z with no App write (the App does not subscribe to security_and_analysis); the 19:00Z tick (rc.10-pre.2) put them back with one PUT per pod at 19:01:19Z and no protection write; 204 at 19:08Z
   exit=0
   ```

   The task expects the next tick to put both back. The protection came back sooner, through the `branch_protection_rule` webhook sync 7 seconds after the edit, and the alerts through the tick. The two phases ran on different images, but neither code path changed between rc.10-pre.1 and rc.10-pre.2.

18. Merge [tomtom-forks/safe-settings#29](https://github.com/tomtom-forks/safe-settings/pull/29) once it is reviewed (needs the user and a reviewer) · verify: `gh pr view 29 -R tomtom-forks/safe-settings --json state --jq .state | grep -qx MERGED`

## Slice 2: Paced org-wide runs

**Delivers:** the runs that read the whole org (the in-process `CRON` tick, `full-sync.js`, a `settings.yml` push, an org-level `repository_ruleset` event and the dry run of a PR that changes `settings.yml`) start no config read and no repo while fewer than 5,000 calls are left in the hour, so webhooks keep their share, and a paced dry run's check run says it can take hours. A push run's check run goes on the pushed commit; scheduled and org-ruleset runs post none. One dev tick logs `QUOTA_GUARD` from a real reading and drops its two check-run calls.

1. Add `test/unit/helpers/robot.js`, a fake robot that loads index.js with the real `Settings` and hands out clients on nock, with a passing seam test next to it (a `repository.edited` delivery reaches nock, and so does a request sent after `jest.advanceTimersByTime` under fake timers), and give `fakeGitHub()` default `x-ratelimit-*` headers. Then open the slice's PR against `cron-quota-design` while [tomtom-forks/safe-settings#29](https://github.com/tomtom-forks/safe-settings/pull/29) is open, else against `main` after rebasing as in task 15, and see CI pass on Node 18 and 20, an early probe of fake timers with nock on CI's Node versions (leaves the machine) · verify: `test -f test/unit/helpers/robot.js && B=$(git branch --show-current) && [ "$(gh pr view "$B" -R tomtom-forks/safe-settings --json headRefOid --jq .headRefOid)" = "$(git rev-parse HEAD)" ] && gh pr checks "$B" -R tomtom-forks/safe-settings`

   ```text
   $ test -f test/unit/helpers/robot.js && B=$(git branch --show-current) && [ "$(gh pr view "$B" -R tomtom-forks/safe-settings --json headRefOid --jq .headRefOid)" = "$(git rev-parse HEAD)" ] && gh pr checks "$B" -R tomtom-forks/safe-settings
   # HEAD 8a7e4b5 = head of tomtom-forks/safe-settings#30 (draft, base cron-quota-design); the seam test's 5 tests pass on both
   test (18)	pass	25s	https://github.com/tomtom-forks/safe-settings/actions/runs/46627066562/job/142571492432
   test (20)	pass	26s	https://github.com/tomtom-forks/safe-settings/actions/runs/46627066562/job/142571491794
   exit=0
   ```

2. Add `test/unit/lib/quotaGuard.test.js` with failing tests of the guard on a client on nock and of the guard in a `Settings` run's repo loop, covering [P-B-17](#p-b-17)–[P-B-24](#p-b-24). [P-B-21](#p-b-21)'s client has retries on, so a guard that let its own `GET /rate_limit` retry would fail it · verify: `[ "$(npx jest test/unit/lib/quotaGuard.test.js -t 'P-B-(1[7-9]|2[0-4]):' --verbose 2>&1 | grep -oE '✕ P-B-(1[7-9]|2[0-4]):' | sort -u | grep -c .)" -eq 8 ]`

   ```text
   $ [ "$(npx jest test/unit/lib/quotaGuard.test.js -t 'P-B-(1[7-9]|2[0-4]):' --verbose 2>&1 | grep -oE '✕ P-B-(1[7-9]|2[0-4]):' | sort -u | grep -c .)" -eq 8 ]
   # 17 tests, each failing on Cannot find module '../../../lib/quotaGuard'
   failing-ids=8
   exit=0
   ```

3. Add `test/unit/index-paced.test.js` with failing entry-point tests, covering the start check of [P-B-17](#p-b-17) and [P-B-20](#p-b-20), [P-B-25](#p-b-25) and [P-B-27](#p-b-27)–[P-B-29](#p-b-29). A paced test also sees the run's first repo request once `/rate_limit` answers 14,000 after the reset, so an entry point that never syncs cannot pass it. The tests of [P-B-26](#p-b-26) and [P-B-30](#p-b-30) pass already: nothing is paced today, and every run posts on the newest commit · verify: `[ "$(npx jest test/unit/index-paced.test.js -t 'P-B-(17|2[05789]):' --verbose 2>&1 | grep -oE '✕ P-B-(17|2[05789]):' | sort -u | grep -c .)" -eq 6 ] && npx jest test/unit/index-paced.test.js -t 'P-B-(26|30):'`

   ```text
   $ [ "$(npx jest test/unit/index-paced.test.js -t 'P-B-(17|2[05789]):' --verbose 2>&1 | grep -oE '✕ P-B-(17|2[05789]):' | sort -u | grep -c .)" -eq 6 ] && npx jest test/unit/index-paced.test.js -t 'P-B-(26|30):'
   # 13 tests fail on behavior: no GET /rate_limit, config and repo requests before the reset, no paced note, check runs on the newest commit
   failing-ids=6
   Tests:       13 skipped, 4 passed, 17 total
   exit=0
   ```

4. Add `SS_QUOTA_FLOOR` to `lib/env.js`, with env tests for the default and an override, and `lib/quotaGuard.js`: readings from response and error headers, the lowest `remaining` among open core windows, `waitForRoom()` with one wait for concurrent callers, its own `GET /rate_limit` with `request: { retries: 0 }`, and the `QUOTA_*` lines, covering [P-B-17](#p-b-17), [P-B-19](#p-b-19)–[P-B-24](#p-b-24) · verify: `npx jest test/unit/lib/quotaGuard.test.js -t 'P-B-(1[79]|2[0-4]):' && npx jest test/unit/lib/env.test.js`

   ```text
   $ npx jest test/unit/lib/quotaGuard.test.js -t 'P-B-(1[79]|2[0-4]):' && npx jest test/unit/lib/env.test.js
   Tests:       2 skipped, 15 passed, 17 total
   Tests:       16 passed, 16 total
   exit=0
   # P-B-21 fails when the guard's GET /rate_limit may retry (checked by dropping `request: { retries: 0 }`)
   ```

5. Pass `run` into `Settings.syncAll` and `Settings.syncSelectedRepos`, and in `eachRepositoryRepos` have each worker ask `run.guard` before it takes its next repo, covering [P-B-18](#p-b-18) · verify: `npx jest test/unit/lib/quotaGuard.test.js -t 'P-B-18:'`

   ```text
   $ npx jest test/unit/lib/quotaGuard.test.js -t 'P-B-18:'
   Tests:       15 skipped, 2 passed, 17 total
   exit=0
   ```

6. In index.js, let `syncAllSettings` take a `run` and ask `run.guard` before `settings.yml` is read, and let `syncInstallation` take `{ paced }`. The `CRON` tick and full-sync.js call `syncInstallation(nop, { paced: true })`; it, the `settings.yml` push, the org-level `repository_ruleset` event and the `settings.yml` PR dry run hand `syncAllSettings` a run whose `QuotaGuard` is built on the run's client just before the call, covering [P-B-17](#p-b-17), [P-B-20](#p-b-20), [P-B-25](#p-b-25), [P-B-26](#p-b-26) · verify: `npx jest test/unit/index-paced.test.js -t 'P-B-(17|2[056]):'`

   ```text
   $ npx jest test/unit/index-paced.test.js -t 'P-B-(17|2[056]):'
   Tests:       7 skipped, 10 passed, 17 total
   exit=0
   ```

7. In the `settings.yml` branch of the `check_run.created` handler, update the check run before the run starts, saying that the run is paced to keep quota for webhooks and can take several hours, covering [P-B-27](#p-b-27) · verify: `npx jest test/unit/index-paced.test.js -t 'P-B-27:'`

   ```text
   $ npx jest test/unit/index-paced.test.js -t 'P-B-27:'
   Tests:       16 skipped, 1 passed, 17 total
   exit=0
   ```

8. Set `run.checkRunSha` in index.js (`null` for `syncInstallation` and the org-level ruleset event, `payload.after` for both push runs), and have `Settings.handleResults` post the check run on that commit without listing commits, or post none for `null`, covering [P-B-28](#p-b-28)–[P-B-30](#p-b-30) · verify: `npx jest test/unit/index-paced.test.js -t 'P-B-(2[89]|30):'`

   ```text
   $ npx jest test/unit/index-paced.test.js -t 'P-B-(2[89]|30):'
   Tests:       11 skipped, 6 passed, 17 total
   exit=0
   ```

9. Add the pacing and the check-run placement to TOMTOM.md's patch set, `SS_QUOTA_FLOOR` to its knobs and the four `QUOTA_*` lines to its markers, covering [P-B-31](#p-b-31) · verify: `grep -q 'quotaGuard' TOMTOM.md && grep -q 'SS_QUOTA_FLOOR' TOMTOM.md && [ "$(grep -oE 'QUOTA_(GUARD|PAUSE|RESUME|UNKNOWN)' TOMTOM.md | sort -u | grep -c .)" -eq 4 ]`

   ```text
   $ grep -q 'quotaGuard' TOMTOM.md && grep -q 'SS_QUOTA_FLOOR' TOMTOM.md && [ "$(grep -oE 'QUOTA_(GUARD|PAUSE|RESUME|UNKNOWN)' TOMTOM.md | sort -u | grep -c .)" -eq 4 ]
   # §3 patch-set row and runtime delta, §4 SS_QUOTA_FLOOR, §5 the four QUOTA_* markers
   exit=0
   ```

10. Run the slice's local checks · verify: `npm run test:unit && npx standard lib/quotaGuard.js test/unit/helpers/github.js test/unit/helpers/robot.js test/unit/helpers/robot.test.js test/unit/lib/quotaGuard.test.js test/unit/index-paced.test.js`

   ```text
   $ npm run test:unit && npx standard lib/quotaGuard.js test/unit/helpers/github.js test/unit/helpers/robot.js test/unit/helpers/robot.test.js test/unit/lib/quotaGuard.test.js test/unit/index-paced.test.js
   # re-run after the end-review fixes (deviation rows 14 and 15)
   Test Suites: 1 skipped, 24 passed, 24 of 25 total
   Tests:       11 skipped, 257 passed, 268 total
   exit=0   # standard clean; quotaGuard, index-paced and the helper tests also passed 5 runs in a row
   ```

11. Push the slice to its PR and see CI pass on Node 18 and 20 (leaves the machine) · verify: `B=$(git branch --show-current) && [ "$(gh pr view "$B" -R tomtom-forks/safe-settings --json headRefOid --jq .headRefOid)" = "$(git rev-parse HEAD)" ] && gh pr checks "$B" -R tomtom-forks/safe-settings`

   ```text
   $ B=$(git branch --show-current) && [ "$(gh pr view "$B" -R tomtom-forks/safe-settings --json headRefOid --jq .headRefOid)" = "$(git rev-parse HEAD)" ] && gh pr checks "$B" -R tomtom-forks/safe-settings
   # HEAD 9a23251 = head of tomtom-forks/safe-settings#30 (draft, base cron-quota-design), after the end-review fixes
   test (18)	pass	23s	https://github.com/tomtom-forks/safe-settings/actions/runs/46633536385/job/142594001484
   test (20)	pass	21s	https://github.com/tomtom-forks/safe-settings/actions/runs/46633536385/job/142594001809
   exit=0
   ```

12. Tag the PR head `2.1.18-tomtom-rc.10-pre.3`, a dev pre-release as `rc.10-pre.2` was, then build and lock its image with the deployment repo's OPERATIONS.md §3 and record the digest in plan.md (needs the user: signed tag, registry login) · verify: `git fetch -q origin --tags && git diff --quiet 2.1.18-tomtom-rc.10-pre.3 HEAD -- index.js lib && grep -qE 'rc\.10-pre\.3.*sha256:[0-9a-f]{12}' docs/sdlc/changes/2026-11-23-cron-sync-quota/plan.md`

   ```text
   $ git fetch -q origin --tags && git diff --quiet 2.1.18-tomtom-rc.10-pre.3 HEAD -- index.js lib && grep -qE 'rc\.10-pre\.3.*sha256:[0-9a-f]{12}' docs/sdlc/changes/2026-11-23-cron-sync-quota/plan.md
   # SSH-signed tag on 9a23251 = PR #30 head, CI green (GitHub: verified, valid); image built 2026-12-01 from a clean checkout of the tag with TOMTOM.md §6's build-image.sh (OPERATIONS.md §3 block)
   2.1.18-tomtom-rc.10-pre.3 sha256:9635424867cc499bb8bad44e3830b8e61e30f2df7d4b8e7e494ef87f03ab4e3c locked: write=False delete=False read=True
   exit=0
   ```

13. Roll dev to that image: a deployment-repo PR with `image.tag` and the §4 row, merged, then Argo CD Refresh, an APP DIFF of only the image, and Sync (needs the user: merge, Argo CD, and the dev kubeconfig and namespace from the guide's verify block as `KUBECONFIG` and `NS`) · verify: `kubectl -n "$NS" rollout status deploy/safe-settings-deployment --timeout=5m && kubectl -n "$NS" get deploy/safe-settings-deployment -o jsonpath='{.spec.template.spec.containers[0].image}' | grep -q ':2.1.18-tomtom-rc.10-pre.3$'`

   ```text
   $ kubectl -n "$NS" rollout status deploy/safe-settings-deployment --timeout=5m && kubectl -n "$NS" get deploy/safe-settings-deployment -o jsonpath='{.spec.template.spec.containers[0].image}' | grep -q ':2.1.18-tomtom-rc.10-pre.3$'
   # deployment PR merged 2026-12-01 14:44Z, synced 2026-12-02 ~15:44Z; pods 4q8pc and qbwfv started 15:44:02Z and 15:44:15Z, no restarts
   deployment "safe-settings-deployment" successfully rolled out
   2/2 pods Ready, tag 2.1.18-tomtom-rc.10-pre.3, imageID sha256:9635424867cc…
   ExternalSecret Ready=True
   exit=0
   ```

14. Read one dev pod's next hourly tick with the team's Loki guide, and record `Dev tick after slice 2: charged=<n> writes=<n> rate_limit=<n> check_run=<n> pauses=<n>` and the tick's `QUOTA_GUARD` line in plan.md, covering [P-B-24](#p-b-24) and [P-B-28](#p-b-28) on real GitHub (needs the user's Loki access). Expected: one `GET /rate_limit` (two if the window resets during the tick), no commits listing or check-run POST, no `QUOTA_PAUSE` or `QUOTA_UNKNOWN` (`pauses=` counts both), and about 2 charged calls and 1 write fewer than slice 1's 724 and 27 · verify: `grep -oE 'Dev tick after slice 2: charged=[0-9]+ writes=[0-9]+ rate_limit=[0-9]+ check_run=[0-9]+ pauses=[0-9]+' docs/sdlc/changes/2026-11-23-cron-sync-quota/plan.md | head -1 | awk -F'[= ]' '{ok = ($7 <= 750 && $9 <= 30 && ($11 == 1 || $11 == 2) && $13 == 0 && $15 == 0)} END {exit !ok}' && grep -qE 'QUOTA_GUARD floor=5000 remaining=[0-9]+ reset=[0-9]{4}-[0-9]{2}-[0-9]{2}T' docs/sdlc/changes/2026-11-23-cron-sync-quota/plan.md`

   ```text
   $ grep -oE 'Dev tick after slice 2: charged=[0-9]+ writes=[0-9]+ rate_limit=[0-9]+ check_run=[0-9]+ pauses=[0-9]+' docs/sdlc/changes/2026-11-23-cron-sync-quota/plan.md | head -1 | awk -F'[= ]' '{ok = ($7 <= 750 && $9 <= 30 && ($11 == 1 || $11 == 2) && $13 == 0 && $15 == 0)} END {exit !ok}' && grep -qE 'QUOTA_GUARD floor=5000 remaining=[0-9]+ reset=[0-9]{4}-[0-9]{2}-[0-9]{2}T' docs/sdlc/changes/2026-11-23-cron-sync-quota/plan.md
   # rc.10-pre.3, pod 4q8pc, 16:00Z tick: the next after the rollout, and the pod's first since it started at 15:44:02Z, so cold (config files 200=19); RECONCILE_DONE errors=12 archived_skipped=48 at 16:01:27Z; no other run in the window; 744 request lines
   Dev tick after slice 2: charged=742 writes=26 rate_limit=1 check_run=0 pauses=0
   2026-12-02T16:00:01Z QUOTA_GUARD floor=5000 remaining=14870 reset=2026-12-02T16:00:03.000Z
   # the start check's reading came from GET /rate_limit, the run's first request. charged counts every line but the 304s and the 2 App-JWT lines, as for slice 1, so it includes the free GET /rate_limit: GitHub charged 741, 2 fewer than slice 1's cold tick (743), with no commits listing and no check-run POST; writes 26 = slice 1's 27 less the check-run POST
   exit=0
   ```

   ```text
   # the warm tick, to compare with slice 1's 724 and 27: rc.10-pre.3, 17:00Z, each pod's second since it started (config files 304=19); RECONCILE_DONE errors=12 archived_skipped=48 at 17:01:24Z (4q8pc) and 17:01:23Z (qbwfv); no other run in the window
   4q8pc: charged=723 writes=26 rate_limit=1 check_run=0 pauses=0   QUOTA_GUARD floor=5000 remaining=14900 reset=2026-12-02T17:00:04.000Z
   qbwfv: charged=723 writes=26 rate_limit=1 check_run=0 pauses=0   QUOTA_GUARD floor=5000 remaining=14899 reset=2026-12-02T17:00:04.000Z
   # GitHub charged 722 (charged less the free GET /rate_limit): 2 calls and 1 write fewer than slice 1's 724 and 27, as expected. The only QUOTA_ lines on dev from the 15:44Z rollout to 17:05Z are these ticks' QUOTA_GUARD lines; its errors are the 12 known per tick (7 protection PUT 404s, 5 ruleset 422s)
   ```

15. Merge the slice's PR once it is reviewed and [tomtom-forks/safe-settings#29](https://github.com/tomtom-forks/safe-settings/pull/29) has merged. While the branch still holds slice 1's own commits, rebase it first with `git rebase --onto origin/main <the last slice 1 commit it holds>` (7de407b when this plan was written), since #29 lands on `main` as one squashed commit (needs the user and a reviewer) · verify: `gh pr view "$(git branch --show-current)" -R tomtom-forks/safe-settings --json state --jq .state | grep -qx MERGED`

## Deviations from Design

Plans do not introduce new architectural decisions. If the plan must differ from the design artifact (`solution-design.md` or `change-design.md`), record it here. A new architectural decision goes back to the design phase: edit the design artifact and review it again.

Required even if empty: write "None." A `change` row needs an updated design artifact and a new approval before the plan is approved. A `gap` row is a mistake.

| ID | Type | Status | Design updated? | Note |
|----|------|--------|-----------------|------|
| Architecture (e) and Components: per-run caches on the `Settings` instance | change | approved | yes, Architecture (e) and Components edited 2026-11-24 | The repo, security-manager and team-grant caches live in a new `lib/runCache.js`, keyed on the run's Octokit client as collaborators.js:9 keys its membership cache; each `Settings` constructor begins a fresh one. The plugins read the caches, and `lib/settings.js` requires the plugins, so caches on the instance would need a require cycle or a new constructor argument on every plugin. Behaviour is unchanged. |
| G5-AC1 | change | approved | yes, G5-AC1 edited 2026-11-24 | [P-B-41](#p-b-41) also has the CronJob's pod mirror the Deployment's pod and container security contexts, `/tmp` volume, service account with its workload-identity label, labels and `extraEnv`, which G5-AC1 does not list. Without them the Job's pod would run as root with a writable root filesystem, which the tenant's admission policy may reject. |

## Replan log

> *Inline guidance:* Empty after the first run. Each later `plan` run that plans the next slice adds one row for each thing that differs from what this plan assumed: a part built another way, a call path that changed, a behaviour that moved, a deviation row, a design edit, something the user learned from an earlier slice. `Plan change` names what the run changed in the program design, the slice list or the tasks, or "none". With **all at once**, delete this section.

| Slice | Assumed | Found | Plan change | Date |
|-------|---------|-------|-------------|------|
| 2 | Slice 2 is proven by unit tests; the design checks the guard on dev only in slice 4's CronJob run ([G6-AC2](change-design.md#g6-ac2)) | Slice 1's unit tests passed on GitHub answers the tests assumed, and only the first dev tick showed 12 protection PUTs that changed nothing ([deviation row 10](#implementation-deviations)). The guard reads headers that the tests fake | Tasks 12–14 roll dev to `rc.10-pre.3` and read one hourly tick: a `QUOTA_GUARD` line from a real reading, one `GET /rate_limit`, no check-run calls | 2026-12-01 |
| 2 | One PR for the change, [tomtom-forks/safe-settings#29](https://github.com/tomtom-forks/safe-settings/pull/29) | #29 holds slice 1 and is approved, in review | Slice 2 gets its own PR, against `cron-quota-design` while #29 is open and rebased onto `main` after #29's squash merge (tasks 1, 15); its dev pre-release is `rc.10-pre.3` | 2026-12-01 |
| 2 | Entry-point tests load index.js | [P-B-25](#p-b-25) names a `CRON` tick and a `full-sync.js` run: index.js schedules `CRON` through `node-cron` when it loads, and full-sync.js starts its run when it is required and calls `process.exit` | R2's test seam: the `CRON` test mocks `node-cron`, and the `full-sync.js` test loads it with `jest.isolateModules`, `createProbot` returning the fake robot and `process.exit` stubbed. Slice 4's `full-sync.test.js` keeps the completion cases and keeps this test passing | 2026-12-01 |
| 2 | `test/unit/helpers/github.js` is slice 1's | The entry-point and repo-loop tests need rate-limit headers on every answer | `fakeGitHub()` gains default `x-ratelimit-*` headers (task 1); R2's file tree says so | 2026-12-01 |
| 2 | Each behavior's test fails before its code exists | [P-B-26](#p-b-26) and [P-B-30](#p-b-30) describe what happens today: nothing is paced, and every run posts on the newest commit | Task 3 checks that their tests pass; they guard the unpaced paths | 2026-12-01 |
| 2 | R2 draws the guard's decision only | Four workers ask the guard at once, and a rejection in a worker ends the run early | R2's data paragraph and a look-twice note: one shared wait, `waitForRoom()` never rejects, the `QUOTA_UNKNOWN` fields and log levels, the `SS_QUOTA_FLOOR` values | 2026-12-01 |
| 2 | R2's org-wide call stack cites lib/settings.js lines | Slice 1 moved them (`syncAll` :23, `createCheckRun` :137, `handleResults` :193, `eachRepositoryRepos` :616 and others) | R2's org-wide call stack points at the current lines | 2026-12-01 |

## Implementation deviations

> *Inline guidance:* Leave the table empty at plan time. `implement` adds one row for each place the code departs from this plan, and reads the rows of earlier slices before it starts the next one. A `change` row is a deliberate departure; a `gap` row is something the plan missed. `Status` starts `pending`. The user decides on each row at the end of the slice's run: `approved` as recorded, or `approved — plan §X / design §Y edited {date}`.

| # | Slice | Task | Type (change/gap) | Description | Status | Date |
|---|-------|------|-------------------|-------------|--------|------|
| 1 | 1 | 1 | gap | The seam test lives in a new file, `test/unit/helpers/github.test.js`, next to the helper. R2's file tree lists only `test/unit/helpers/github.js`. | approved | 2026-11-24 |
| 2 | 1 | 2 | gap | `test/unit/lib/plugins/repository.test.js` held an `it.only('syncs topics')`, which made jest skip every other test in the file, the new [P-B-3](#p-b-3) tests included. It is now a plain `it`; the file's three existing tests pass. | approved | 2026-11-24 |
| 3 | 1 | 2 | change | [P-B-2](#p-b-2)'s apply-mode test (exactly one PUT) already passed before the fix. A NOP-mode test was added that failed before it: the reported modification names only the flag that differs (`lock_branch`), not the three that match. | approved | 2026-11-24 |
| 4 | 1 | 3 | gap | [P-B-10](#p-b-10) as written (repos with labels, branches, and only teams) makes two repo reads before the cut too, so its test could not fail. Built: repo A has repository settings and labels, B branches, C only teams; four `GET /repos/{o}/{r}` before the cut, two after. | approved | 2026-11-24 |
| 5 | 1 | 3 | change | [P-B-14](#p-b-14) ("one DELETE, as today") already passed. Its test config also adds a collaborator the archived repo lacks, so it failed before the cut on the extra PUT; it now checks the removals-only mode together with the DELETE. | approved | 2026-11-24 |
| 6 | 1 | 8 | gap | The test helper's `fakeGitHub().on()` answered with the first matching route, so a test could not override a common route, and a [P-B-9](#p-b-9) test could never pass. A later registration now answers first. Test code only. | approved | 2026-11-24 |
| 7 | 1 | 6, 9 | change | Cross-file surface R2 does not draw. `lib/runCache.js` also exports `of`, `setRepo`, `setDefaultBranch`, `startListing`, `endListing` and `isWalkingListing`, used by settings.js and the plugins. The Collaborators plugin takes a 7th constructor argument, `{ removalsOnly: true }`, which `syncArchivedRepo` passes to Collaborators only (end-review fix b426632). | approved | 2026-11-24 |
| 8 | 1 | 6 | change | `lib/plugins/archive.js` also writes the answer of its archive or unarchive PATCH into the run cache's repo entry; R2 has archive.js only read the entry. Added so a later plugin of the same run does not work from the state before the PATCH. Kept, with a test, at the end-review (b426632); the test's PATCH answer differs from the GET in `description`, because the repository plugin ignores `archived`. | approved | 2026-11-24 |
| 9 | 1 | 8 | gap | A PR dry run's check-run summary renders only rows that carry a diff. The Repository plugin's Dependabot alert and security-update rows carry a text message (lib/nopcommand.js:9-10 gives them null additions, modifications and deletions), and lib/settings.js:249 skips such rows; rows are also deduplicated per type, repo and plugin first (:207-211). So a repo whose only difference is its alert state is listed as considered, with no change, although [G1-AC8](change-design.md#g1-ac8) says "A repo with a real difference shows exactly that change". The same holds on origin/main (settings.js:240), so slice 1 did not introduce it. The summary test uses a `description` difference instead (b426632). Fixed at the gate in 24e412d: in the check-run summary and the PR comment, a text row that names an endpoint now counts as a change (`isTextMessage` and `isChange` in lib/settings.js), so an alert-only repo shows a change in its Repository column and a `✋ Enabling Dependabot alerts` comment row. This covers the text rows with an endpoint of every plugin (teams, autolinks, labels, collaborators, branches, repository, rulesets, custom properties), not only the alert rows; text rows without one (Force_create skipped, validator passes) stay out. Still not shown: the environments plugin's rows, whose endpoint is undefined because `nopifyRequest` in lib/plugins/environments.js passes a URL string to `NopCommand` (as on main), so slice 4's `NOP_CHANGE` lines would miss them too unless that slice fixes it; and in the PR comment, the per-repo dedupe still hides a repo's alert row behind an earlier Repository diff row. The fix was not end-reviewed (review cap reached). | approved | 2026-11-24 |
| 10 | 1 | 4, 13–15 | gap | Task 4 flattened only the four `{enabled}` flags. The first dev tick on `rc.10-pre.1` (2026-11-30 17:00Z, cold, both pods: 753 charged, 37 writes) still sent 12 protection PUTs that changed nothing, on the 12 repos whose suborg or repo file lists a bypass app. GitHub returns the apps, teams and users of `restrictions`, `bypass_pull_request_allowances` and `dismissal_restrictions` as objects, which mergeDeep matched by their display `name` ("Azure Pipelines") against the configured slug; and it keeps a configured `block_creations: true` as false when there are no push restrictions. Fixed in b836930: the lists are compared by slug and login, and `block_creations` without push restrictions is left out of the comparison (the PUT still sends it); [P-B-1](#p-b-1) and [P-B-2](#p-b-2) gained two tests each. Replayed on that tick's 19 PUTs with the live protection, 9 remain: the 7 to branches GitHub cannot protect, and 2 to configs that list an app GitHub does not keep. On prod, 753 of the 3,707 branches compared in the 6 days to 11-30 differed in an allow-list. Tasks 13 and 14 now name `rc.10-pre.2`. | approved | 2026-11-30 |
| 11 | 2 | 1, 2, 10 | change | Test surface R2 does not draw. `test/unit/helpers/github.js` also exports `quota()`, `rateLimitAnswer()`, `nowSeconds()`, `until()` and `settle()` (they wait by real time, [row 16](#implementation-deviations)); `fakeGitHub()` gains `rateLimit()` and answers `GET /rate_limit` with the window of its default headers unless a test routes it (added in task 10: once the `CRON` tick and `full-sync.js` were paced, task 1's seam tests got the fake's 418 there, the guard failed closed and Jest did not exit); `newSettings()` takes `run` and `log`. `test/unit/helpers/robot.js` also loads `full-sync.js` (`runFullSync()`) and holds the fixtures both test files share (`adminRepo()`, `managedRepos()`, `pullRequest()`, `deliveries`, `repoRequests()`); its seam test has 5 tests, also `info()`, a `CRON` tick and a `full-sync.js` run. Test code only. | approved | 2026-12-01 |
| 12 | 2 | 4 | change | Log-line details R2 leaves open. A pause that spans more than one reset (after the reset `GET /rate_limit` is still below the floor) logs one `QUOTA_PAUSE` per reset it waits for, each with its own `resume_at`, and one `QUOTA_RESUME` whose `waited_s` counts from the first; R2's "one pause logs one `QUOTA_PAUSE`" is about callers that share a wait. `QUOTA_UNKNOWN error=` carries the HTTP status, or the message in JSON quotes when there is none (`error="socket hang up"`), so the line stays key=value. With `SS_QUOTA_FLOOR=0` the guard returns at once and logs nothing, also no `QUOTA_GUARD`. TOMTOM.md §5 says all three. | approved | 2026-12-01 |
| 13 | 2 | 6, 8 | gap | `handler.js` (the AWS Lambda scheduler, which TomTom does not deploy) also calls `syncInstallation()`, a whole-org run the plan does not name. It stays unpaced: the plan has only the `CRON` tick and `full-sync.js` ask for `{ paced: true }`, and a Lambda run ends after at most 15 minutes, so it could not wait for a reset. With task 8's `checkRunSha: null` for `syncInstallation` it now posts no check run, like every scheduled run. Raised by the end-review. | approved | 2026-12-01 |
| 14 | 2 | 5 | change | Task 5 says each worker asks `run.guard` "before it takes its next repo". Built after the end-review: the worker takes its repo, then asks the guard before it starts it. Asked first, a worker could get room and, before its next microtask, another worker could see a repo left, ask with a reading just lowered by an answer, and pause, while the first worker took that last repo; the run's end then waited for the reset, with a needless `QUOTA_PAUSE`. Taken first, a worker with nothing left never waits. No repo starts below the floor either way; the P-B-18 tests pass unchanged, and no test can force that interleaving. | approved | 2026-12-01 |
| 15 | 2 | 4, 7 | change | Three guards the plan does not draw, added after the end-review, each with a test written first. (a) After a pause the guard decides on the lower of `GET /rate_limit`'s answer and the other open windows, also when the pod's clock says the answer's window has reset: with a clock ahead of GitHub's and a second, higher window, the run would otherwise resume below the floor (a [P-B-19](#p-b-19) test). (b) A reading whose reset is more than two hours ahead is dropped, and a `GET /rate_limit` answer with one is no reading (`QUOTA_UNKNOWN`), since a wait for it would overflow `setTimeout` and spin (two [P-B-23](#p-b-23) tests). (c) When the paced note cannot be written, index.js logs a warning and the dry run still runs and completes its check run (a [P-B-27](#p-b-27) test). | approved | 2026-12-01 |
| 16 | 2 | 1–3, 11 | gap | CI failed on f520abe and cdcb936, two commits that change only plan.md, with a different set of tests each time: a [P-B-25](#p-b-25) test (`full-sync.js`), then two [P-B-24](#p-b-24) tests and a [P-B-25](#p-b-25) test (org-level ruleset event). Each moved the fake clock before the guard had started the timer it waits on, so the run never resumed. Cause: `until()` and `settle()` counted event-loop turns, but nock answers through Node's own `timers` module, which fake timers leave real, so each answer takes a millisecond or more of real time, and a fast runner spends 1,000 turns in less. Fixed in test code only. `until()` and `settle()` now wait by real time: at most 4 s, and until 100 ms pass without a new request. Each test that moves the clock first waits for the guard's `QUOTA_PAUSE` or `QUOTA_UNKNOWN` line, which the guard logs in the turn in which it starts its timer. The [P-B-21](#p-b-21) test moves the clock to 59 s in one step. Two helper tests, written first, failed on the old helpers. | approved | 2026-12-02 |
