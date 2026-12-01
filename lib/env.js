// TomTom: a whole number of calls from the environment, or the default when unset or not a whole number
function wholeNumber (value, fallback) {
  const text = String(value === undefined ? '' : value).trim()
  return /^\d+$/.test(text) ? parseInt(text, 10) : fallback
}

module.exports = {
  ADMIN_REPO: process.env.ADMIN_REPO || 'admin',
  CONFIG_PATH: process.env.CONFIG_PATH || '.github',
  SETTINGS_FILE_PATH: process.env.SETTINGS_FILE_PATH || 'settings.yml',
  DEPLOYMENT_CONFIG_FILE_PATH: process.env.DEPLOYMENT_CONFIG_FILE || 'deployment-settings.yml',
  CREATE_PR_COMMENT: process.env.CREATE_PR_COMMENT || 'true',
  CREATE_ERROR_ISSUE: process.env.CREATE_ERROR_ISSUE || 'true',
  BLOCK_REPO_RENAME_BY_HUMAN: process.env.BLOCK_REPO_RENAME_BY_HUMAN || 'false',
  FULL_SYNC_NOP: process.env.FULL_SYNC_NOP === 'true',
  // If set to 'true', then when a team is referenced in a repo settings file but does not
  // exist in the org, safe-settings will create it. Default 'false' (TomTom: teams are
  // managed by a separate Terraform pipeline in tomtom-internal/admin).
  FEATURE_CREATE_TEAMS_IF_NOT_EXIST: process.env.FEATURE_CREATE_TEAMS_IF_NOT_EXIST || 'false',
  // Unless set to 'false', the collaborators plugin only manages organization members: a configured
  // collaborator who is not a member is never invited as an outside collaborator, and their existing
  // invitation or access to the repo is removed. Default 'true' (TomTom: organization access comes only
  // from the access package, through SCIM). 'false' restores the upstream behaviour.
  COLLABORATORS_MEMBERS_ONLY: process.env.COLLABORATORS_MEMBERS_ONLY || 'true',
  // The team that gets read access to every new repository, once, when it is created. Default
  // 'all-employees' (TomTom: Policy - Transparency-by-default). 'false' restores the upstream behaviour.
  TRANSPARENCY_TEAM: process.env.TRANSPARENCY_TEAM || 'all-employees',
  // A paced run (the CRON tick, full-sync.js, a settings.yml push or PR dry run, an org-level ruleset event)
  // starts no config read and no repo while fewer calls than this are left in the installation's hourly quota,
  // so webhooks keep their share (lib/quotaGuard.js). Default 5000 (TomTom); 0 never pauses.
  SS_QUOTA_FLOOR: wholeNumber(process.env.SS_QUOTA_FLOOR, 5000)
}
