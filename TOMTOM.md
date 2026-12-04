# TomTom fork of safe-settings

## 1. Purpose

TomTom's production fork of [safe-settings](https://github.com/github-community-projects/safe-settings):
upstream **2.1.18** plus a small TomTom patch set (§3).

- **Never push to, or open PRs against, upstream** from this repo.
- The GitHub web UI defaults to the **parent** repo: *Contribute → Open pull request*, the
  *Compare & pull request* banner and the base-repository picker all target upstream; *Sync fork*
  pulls upstream changes into our branch. Don't use them.
- `gh` in a fork clone can also pick the parent. Always be explicit:

```bash
gh repo set-default tomtom-forks/safe-settings          # once per clone
gh pr create -R tomtom-forks/safe-settings --base main --head <branch>
git remote add upstream https://github.com/github-community-projects/safe-settings.git
#   (if `upstream` already exists: git remote set-url upstream <same URL>)
git remote set-url --push upstream DISABLED             # upstream is fetch-only
```

## 2. Branches and tags

| Ref | Meaning |
|---|---|
| `main` | Release branch. Production runs the deployed tag (rc.7); `main` can be ahead of it. Ruleset: PR + 1 approval, linear history, squash merge queue, no force-push or deletion. |
| `2.1.18-tomtom-rc.7` | **Production.** The only rollback target. |
| `2.1.18-tomtom-rc.4` … `rc.6` | Superseded. **Not rollback targets**: each lacks later fixes (see the tag message). |
| `0.3.3` | Legacy line (upstream 0.x + TomTom patches). Historical only. |
| `archive/*` | Abandoned branches kept as tags. |
| `main-tomtom`, `main-tomtom-v2` | Old branch names (`main-tomtom` = `0.3.3`, `main-tomtom-v2` = rc.7). Will be deleted; don't branch from them. |
| Other tags (`0.1.x`–`0.3.2*`, `0.NaN.*`, `1.x`, `2.0.x`, `2.1.0`–`2.1.10`) | Inherited from upstream or old builds. Ignore. Upstream tags after 2.1.10 (incl. `2.1.18`) are not on the fork: `git fetch upstream --tags`. |

- **Rule: image tag `X` is built only from git tag `X`** (§6). For the existing rc.4–rc.7 and `0.3.3`
  images, the tag message records that the image's app files are byte-identical to the tagged commit.
- rc.1–rc.3 images have no git tags. Don't deploy them.
- The `*-tomtom*`, `0.3.3` and `archive/*` tags are annotated and signed. A tag ruleset blocks deleting or moving them.
- `package.json` says `2.1.18-tomtom-rc.1` in every build. It doesn't identify the build; the tag does.
- The intended deployed tag is pinned in an internal TomTom deployment repository. Deploys are applied
  manually, so confirm against the running deployment.
- Rollback below rc.7 is unsafe. Fix forward instead: revert or fix on `main`, then tag `2.1.18-tomtom-rc.<n+1>`.

## 3. TomTom patch set (vs upstream 2.1.18)

```bash
git log --oneline --reverse 594f3c7..2.1.18-tomtom-rc.7   # 594f3c7 = upstream tag 2.1.18
git log --oneline 2.1.18-tomtom-rc.7..origin/main          # anything newer on main
```

Oldest first; the three rebase-record commits share one row.

| SHA | Area | Change and reason |
|---|---|---|
| `3341076` | `conf/`, `docker-compose.yml` | Ported legacy deployment config + dev compose file. Not used (§7). |
| `fd97e6f` | teams | `FEATURE_CREATE_TEAMS_IF_NOT_EXIST` flag: teams are managed outside safe-settings. |
| `cf1d8d8` | mergeDeep / autolinks | Change detection skipped every key containing `url`, so `url_template` edits were dropped. |
| `50c2ffd` | settings | Disabled rulesets plugin + org-level guard (plugin re-enabled by `79e6e5f`). |
| `9fedcec` `11cf9d4` `39b3280` | `docs/rebase-2.1.18/baselines/` | Rebase records: port decisions, test and smoke-test logs. |
| `b4dc3e5` | `package.json` | Version `2.1.18-tomtom-rc.1` (never bumped since). |
| `e9ff3bc` | settings | Clone shared org/suborg `repository` config per repo: shared mutation leaked `name` across concurrent repos, which caused unintended rename `PATCH`es. |
| `742fc40` | labels, collaborators, mergeDeep, environments | Label rename via `name`/`new_name`; full invite permission map; milestones matched by `title`; singular `{name, type}` env branch policy. |
| `79e6e5f` | settings | Re-enabled rulesets plugin. |
| `754b8b2` | settings (suborgs) | Suborg conflict: last file wins + `SUBORG_CONFLICT` warning, instead of aborting the whole sync. |
| `c1216de` | branches | Always send `required_status_checks`, so branch protection no longer fails with a 422. |
| `fefb710` | settings, autolinks | Bounded repo worker pool; `await` on autolink create so its errors are caught; `RECONCILE_DONE` marker. |
| `2a5dbaa` | settings | A failing repo is logged and counted instead of killing a pool worker. |
| `9d3bd1b` | collaborators | Members only: a configured collaborator who is not an organization member is never invited as an outside collaborator, and their invitation or repo access is removed. Organization access comes only from the access package (SCIM); after the 2026-10-15 offboarding, `member` events from SCIM made safe-settings re-invite leavers. `COLLABORATORS_MEMBERS_ONLY` (§4), `COLLABORATOR_NOT_MEMBER` (§5). |
| `65c3885` | repository.created | Transparency-by-default: a new repository gets `all-employees` read access once, before its settings sync, so a repo or suborg config still decides which teams keep access and owners can opt out later. The retired github-settings app did this until dx-rc#1097 removed it on 2026-09-09; since then new repos got no `all-employees`. `TRANSPARENCY_TEAM` (§4), `TRANSPARENCY_GRANTED` and `TRANSPARENCY_FAILED` (§5). |
| (next tag) | settings (archived repos) | Archived repos are skipped before any API call, using the `archived` flag of the installation listing (hand port of upstream 3.0.0 `7a064fd` + `a680b0b`). Unlike upstream, teams and collaborators are still synced on archived repos (GitHub accepts those writes), but only when the repo's config has them. Repo settings, topics, branches, labels, rulesets and autolinks on archived repos are no longer touched. A repo whose config says `archived: false` is still unarchived; webhook and selected-repo syncs pay one GET. The installation is listed once per run at 100 per page. Before this, 74% of API calls and most errors (403 read-only) came from archived repos, and zzz_archived runs took 4-12 h. `archived_skipped` in `RECONCILE_DONE` (§5). |
| (next tag) | plugins, `lib/runCache.js` (writes that change nothing) | A sync no longer sends writes that change nothing and reads each thing once. (a) Branch protection: GitHub returns `allow_force_pushes`, `allow_fork_syncing`, `block_creations` and `lock_branch` as `{enabled: <bool>}`, which never equalled the configured booleans, so every protected branch was rewritten on every run; they are flattened like the other flags. The apps, teams and users of `restrictions`, `bypass_pull_request_allowances` and `dismissal_restrictions` come back as objects, which were matched by their display `name` ("Azure Pipelines") against the configured slugs and logins, so a branch whose config lists an app was rewritten on every run too; they are compared by slug and login. A configured `block_creations: true` without push restrictions, which GitHub stores as false, is left out of the comparison; the PUT still sends the config as it is. (b) Dependabot alerts: `GET .../vulnerability-alerts` (204 on, 404 off) first, and the PUT or DELETE only on a difference; any other answer writes as before. (c) Teams: a listed team outside the config (the org-role teams on every repo) is deleted only when it has a repo-level grant, so the DELETE that removed nothing is gone. A run that walks the installation listing reads each team's grant list once (`GET /orgs/{org}/teams/{slug}/repos`); any other run, or a list that cannot be read, checks the team on the repo; a check that fails leaves the DELETE as it was. (d) Collaborators on archived repos: only removals are kept (GitHub refuses the PUT and the invitation PATCH there), in apply and in dry-run mode. (e) `lib/runCache.js`: `GET /repos/{o}/{r}` once per repo per run (archive check, repository, branches and labels plugins; a PATCH response or a default-branch rename updates the entry) and `GET /orgs/{org}/security-managers` once per run (404 and 410 mean none; any other failure is not kept). The caches are keyed on the run's Octokit client, and each `Settings` begins a fresh set. Dry runs now wait for the calls they count before returning their rows, the two disable rows (alerts, security updates) name their repo and endpoint, and a dry run without `payload.check_run` ends before the PR comment and the check-run update. |
| (next tag) | index.js, settings, `lib/quotaGuard.js` (paced org-wide runs, check-run placement) | The runs that read the whole org (the in-process `CRON` tick, `full-sync.js`, a `settings.yml` push, an org-level `repository_ruleset` event and the dry run of a PR that changes `settings.yml`) are paced: before they load their config and before each repo they ask a quota guard, which waits for the quota's reset while fewer than `SS_QUOTA_FLOOR` calls are left (§4), so webhook syncs keep their share. Repos already started finish. The guard reads the `x-ratelimit-*` headers of the run's own answers (an answer without `x-ratelimit-resource` counts as core; search and the App's `/app` requests are left out; the lowest remaining among the open windows counts) and asks `GET /rate_limit`, which is free, without retries when it has no reading and after each wait. Without any reading it starts nothing and asks again every 60 s. A paced dry run's check run says from the start that the run can take several hours. Per-repo webhook syncs, suborg and repo-file pushes and their dry runs are not paced. Check runs: a scheduled run and the full sync of an org-level ruleset event post none, and a push run posts on the pushed commit (`after`) instead of the admin repo's newest commit, which could show another run's result; every other run posts as before. `QUOTA_*` lines (§5). |

Runtime delta: `index.js`, `full-sync.js`, `lib/settings.js`, `lib/env.js`, `lib/mergeDeep.js`, `lib/transparency.js`, `lib/runCache.js`, `lib/quotaGuard.js`, `lib/plugins/{archive,autolinks,branches,collaborators,diffable,environments,labels,repository,teams}.js`.

## 4. Configuration knobs (TomTom-only)

| Env var | Default | Effect |
|---|---|---|
| `FEATURE_CREATE_TEAMS_IF_NOT_EXIST` | `false` | Only the string `true` lets the teams plugin create a missing team. Otherwise the team is skipped with the info log `Feature to create teams is disabled. Team <name> not found, skipping.` |
| `SS_REPO_CONCURRENCY` | `4` | Maximum number of repos processed at once during org-wide and suborg syncs. Unset, invalid or `0` → 4; negative → 1. |
| `SS_QUOTA_FLOOR` | `5000` | A paced run (§3: the `CRON` tick, `full-sync.js`, a `settings.yml` push or PR dry run, an org-level `repository_ruleset` event) loads its config and starts each repo only while at least this many calls are left in the installation's hourly quota, and otherwise waits for the reset. A whole number of calls; unset or invalid → 5000; `0` never pauses. Per-repo webhook syncs, suborg and repo-file pushes and their dry runs are never paced. |
| `COLLABORATORS_MEMBERS_ONLY` | `true` | Unless `false`, the collaborators plugin checks organization membership (`GET /orgs/{org}/memberships/{user}`, state `active`) once per user per sync run and leaves non-members, including pending organization invitations, out of the desired state: no invitation, and Diffable removes their pending invitation or direct access. Members are managed as before. If the check fails, the repo's collaborators are not changed and the error is logged (an `ERROR` row in a PR check). `false` restores the upstream behaviour (outside collaborator invitations). |
| `TRANSPARENCY_TEAM` | `all-employees` | The team that gets read access (`pull`) to every new repository, once, on `repository.created`, before the settings sync. The grant is not enforced afterwards: a repo or suborg config that lists teams without it removes it in that same sync, and owners can remove it later. A failed grant is logged and the sync still runs. `false` restores the upstream behaviour (no grant). |

All other variables are as upstream (see README).

## 5. Log markers

| Marker (exact format) | Level | When |
|---|---|---|
| `RECONCILE_DONE errors=<n> archived_skipped=<m>` | info | End of every non-dry-run sync (org, suborg, selected repos, single repo), including after a caught error. Each webhook event logs its own marker and events overlap, so **correlate by the `id` field** on the log line (the webhook delivery id). **If an event's run starts and its marker never appears, the run died or hung.** Not so for a paced run (§3) whose last `QUOTA_PAUSE` has a `resume_at` still ahead: it waits for the reset, and a re-trigger would start a second org-wide run. `<n>` = errors collected in that run; a non-zero count is common and is not by itself a failure. `<m>` = distinct archived repos skipped in that run (from the next tag on). Not logged in dry-run (PR check) mode, or for a single-repo sync that stops early on a restricted repo. |
| `SUBORG_CONFLICT repo=<repo> winner=<path> loser=<path>` | warn | While suborg configs load, when the same repo name (or the identical glob string) is stored by more than one suborg file (via `suborgrepos`, `suborgteams` or `suborgproperties`). Repeats on every run until the config is fixed. Overlapping but different globs (e.g. `foo-*` vs `foo-bar`) are **not** detected: the earliest-loaded matching entry wins silently. |
| `COLLABORATOR_NOT_MEMBER repo=<owner>/<repo> user=<login>` | warn | During a collaborators sync, for each collaborator configured for the repo who is not an organization member, so safe-settings does not invite them and removes their invitation or access. Repeats on every sync of that repo until the entry is removed from the config. In a PR check the same users are listed under *Collaborators (not organization members)*. |
| `TRANSPARENCY_GRANTED repo=<owner>/<repo> team=<team>` | info | On `repository.created`, after the team got read access. Logged with the webhook delivery `id`, before that event's `RECONCILE_DONE`. |
| `TRANSPARENCY_FAILED repo=<owner>/<repo> team=<team> status=<code>: <message>` | error | On `repository.created`, when the grant failed (e.g. `404` if the team does not exist in the org). The repo's settings are still synced; grant the team by hand. |
| `QUOTA_GUARD floor=<f> remaining=<n> reset=<iso>` | info | Once per paced run (§3), at its first decision: the start check, before the config load. `<n>` and `<iso>` are the calls left and the reset time of the lowest open core window, from a real reading (headers or `GET /rate_limit`). Logged with the run's logger, so a run that a webhook started carries its delivery `id`. |
| `QUOTA_PAUSE remaining=<n> floor=<f> resume_at=<iso>` | info | A paced run starts no repo (or, at the start check, no config load) until `<iso>`, the window's reset plus 5 s; repos already started finish. The run's workers share the pause. Logged again when `GET /rate_limit` after the reset is still below the floor. |
| `QUOTA_RESUME waited_s=<s> remaining=<n>` | info | The paced run goes on after a pause; `<s>` = seconds since its first `QUOTA_PAUSE`, `<n>` = calls left. |
| `QUOTA_UNKNOWN error=<status or "message"> retry_s=60` | warn | A paced run has no reading (no rate-limit headers, or none whose reset is ahead) and its `GET /rate_limit` failed or gave no usable window (one that resets within two hours): it starts nothing and asks again in 60 s. Repeats while GitHub does not answer, so an outage stalls paced runs. |

## 6. Building an image

Build only from a **clean checkout of a tag**. The Dockerfile copies `package*.json`, `index.js` and
`lib/` from the working tree, and `.dockerignore` excludes `.git`, so the script passes the revision as a label.
Run it as a script (it uses `set -e`), not pasted into an interactive shell.

```bash
#!/usr/bin/env bash
# Usage: bash build-image.sh 2.1.18-tomtom-rc.N     (an existing, pushed git tag)
set -euo pipefail
TAG="$1"
git clone --depth 1 --branch "$TAG" https://github.com/tomtom-forks/safe-settings.git "ss-$TAG"
cd "ss-$TAG"
[ -z "$(git status --porcelain)" ] && [ "$(git describe --tags --exact-match)" = "$TAG" ] \
  || { echo "not a clean checkout of tag $TAG" >&2; exit 1; }
docker buildx build --platform linux/amd64 \
  --label org.opencontainers.image.source=https://github.com/tomtom-forks/safe-settings \
  --label org.opencontainers.image.version="$TAG" \
  --label org.opencontainers.image.revision="$(git rev-parse HEAD)" \
  -t "<registry>/tomtom-forks/safe-settings:$TAG" --push .
```

Never re-push an existing image tag (registry tags are mutable; git tags are not). Record the resulting digest with the deployment change.

## 7. Legacy files

`conf/deployment.yaml` and `docker-compose.yml` are **not used** by the TomTom deployment. The image
doesn't contain them, and the deployment config is supplied at runtime (`DEPLOYMENT_CONFIG_FILE`) by the
internal deployment repository. The upstream deployment samples (`helm/`, `serverless.yml`, …) are
unchanged and unused. Of the inherited workflows, only *Node.js CI* is enabled; the release workflows are disabled.
