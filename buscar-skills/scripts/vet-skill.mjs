#!/usr/bin/env node
// Vet an agent skill from the skills.sh registry before recommending or
// installing it. Collects the published security audits, GitHub repository
// facts and the list of files the skill ships, then gives one verdict:
//
//   approved  no auditor flags it, no code files, repository not archived
//   review    one auditor flags it, or it ships code, or the repo is archived:
//             read the findings and the code before recommending it
//   blocked   two or more auditors flag it: do not recommend it
//   no-data   no audit data could be read: say it is unaudited and rely on
//             reading the content yourself
//
// It never installs anything and never runs the content it evaluates.
// Node.js 18+ (the skills CLI itself needs 22.20+). No dependencies.

import { pathToFileURL } from 'node:url';

const USAGE = `Usage: node vet-skill.mjs <source> <skill> [--json]

  <source>  what precedes "@" in npx skills find output, e.g. example-org/agent-skills
  <skill>   the skill name, e.g. react-performance
  --json    print machine-readable JSON instead of a summary

Environment: GITHUB_TOKEN or GH_TOKEN (optional, raises GitHub API limits),
SKILLS_API_URL (optional, defaults to https://skills.sh).

Verdicts: approved | review | blocked | no-data`;

const FLAGGED_RISKS = new Set(['medium', 'high', 'critical']);
const TEXT_EXTENSIONS = new Set(['md', 'mdx', 'markdown', 'txt', 'json', 'yaml', 'yml', 'toml', 'csv']);
const ASSET_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'pdf', 'woff', 'woff2', 'ttf', 'otf',
]);
const MAX_SKILL_MD_READS = 60;
const TIMEOUT_MS = 15_000;

// ---------------------------------------------------------------------------
// Pure functions (exported for tests)
// ---------------------------------------------------------------------------

/** Normalize one audit entry from /api/v1/skills/audit into a flat shape. */
export function normalizeAudit(raw) {
  return {
    provider: String(raw?.provider ?? raw?.slug ?? 'unknown'),
    slug: raw?.slug ? String(raw.slug) : undefined,
    status: raw?.status ? String(raw.status).toLowerCase() : undefined,
    risk: raw?.riskLevel ?? raw?.risk ? String(raw.riskLevel ?? raw.risk).toLowerCase() : undefined,
    alerts: typeof raw?.alerts === 'number' ? raw.alerts : undefined,
    summary: raw?.summary ? String(raw.summary) : undefined,
    categories: Array.isArray(raw?.categories) ? raw.categories.map(String) : [],
    auditedAt: raw?.auditedAt ?? raw?.analyzedAt,
  };
}

/** Same rule as the skills CLI (isFlaggedAudit): warn/fail, any alert, or medium+ risk. */
export function isFlagged(audit) {
  if (!audit) return false;
  return (
    audit.status === 'warn' ||
    audit.status === 'fail' ||
    (audit.alerts ?? 0) > 0 ||
    FLAGGED_RISKS.has(String(audit.risk ?? '').toLowerCase())
  );
}

/** Split a skill's file paths into instructions/data, assets and other (code, binaries). */
export function classifyFiles(paths) {
  const groups = { instructions: [], assets: [], other: [] };
  for (const path of paths) {
    const name = path.split('/').pop() ?? '';
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
    if (TEXT_EXTENSIONS.has(ext)) groups.instructions.push(path);
    else if (ASSET_EXTENSIONS.has(ext)) groups.assets.push(path);
    else groups.other.push(path);
  }
  return groups;
}

/**
 * Decide the verdict.
 * @param {object} facts
 * @param {Array|null} facts.audits normalized audits, or null when they could not be read
 * @param {{other: string[]}|null} [facts.files] classified files, or null when unknown
 * @param {{archived?: boolean}|null} [facts.repo] repository facts, or null when unknown
 */
export function verdict({ audits, files = null, repo = null }) {
  const reasons = [];
  const flagged = (audits ?? []).filter(isFlagged);

  if (files?.other?.length) {
    reasons.push(
      `ships ${files.other.length} file(s) that are not instructions or data (read them first): ` +
        files.other.slice(0, 5).join(', ') +
        (files.other.length > 5 ? ', ...' : '')
    );
  }
  if (repo?.archived) reasons.push('repository is archived (no maintenance)');

  if (!audits || audits.length === 0) {
    reasons.unshift('no security audit data: treat it as unaudited and read the content yourself');
    return { verdict: 'no-data', reasons };
  }
  for (const audit of flagged) {
    reasons.unshift(
      `flagged by ${audit.provider}` +
        [audit.status, audit.risk].filter(Boolean).map((v) => ` ${v}`).join('') +
        (audit.summary ? `: ${audit.summary}` : '')
    );
  }
  if (flagged.length >= 2) return { verdict: 'blocked', reasons };
  if (flagged.length === 1 || files?.other?.length || repo?.archived) {
    return { verdict: 'review', reasons };
  }
  return { verdict: 'approved', reasons: ['all audits pass and the skill ships no code'] };
}

/** Read the `name:` field from SKILL.md frontmatter. */
export function frontmatterName(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(text ?? ''));
  if (!match) return null;
  const line = match[1].split(/\r?\n/).find((l) => /^name\s*:/.test(l));
  if (!line) return null;
  return line.replace(/^name\s*:\s*/, '').trim().replace(/^["']|["']$/g, '');
}

/**
 * Find the folder of the skill named `skillName` in a repository tree.
 * Folders named like the skill are checked first, then the other SKILL.md files.
 * @param {string[]} tree all file paths of the repository
 * @param {string} skillName
 * @param {(path: string) => Promise<string|null>} readSkillMd
 * @returns {Promise<string|null>} folder path ('' for the repository root) or null
 */
export async function findSkillFolder(tree, skillName, readSkillMd) {
  const skillMds = tree.filter((p) => p === 'SKILL.md' || p.endsWith('/SKILL.md'));
  const folderOf = (p) => (p === 'SKILL.md' ? '' : p.slice(0, -'/SKILL.md'.length));
  const baseOf = (folder) => folder.split('/').pop();
  const ordered = [
    ...skillMds.filter((p) => baseOf(folderOf(p)) === skillName),
    ...skillMds.filter((p) => baseOf(folderOf(p)) !== skillName),
  ];
  for (const path of ordered.slice(0, MAX_SKILL_MD_READS)) {
    const text = await readSkillMd(path);
    if (frontmatterName(text) === skillName) return folderOf(path);
  }
  return null;
}

/** True when the source is GitHub shorthand (owner/repo). */
export function isGitHubSource(source) {
  return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]+$/.test(source) && !source.endsWith('.git');
}

// ---------------------------------------------------------------------------
// Network
// ---------------------------------------------------------------------------

function apiBase() {
  return (process.env.SKILLS_API_URL || 'https://skills.sh').replace(/\/+$/, '');
}

function encodePath(value) {
  return value.split('/').map(encodeURIComponent).join('/');
}

async function getJson(fetchImpl, url, headers = {}) {
  const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return response.json();
}

async function getText(fetchImpl, url, headers = {}) {
  const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) return null;
  return response.text();
}

function githubHeaders() {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  return {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'vet-skill',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

/** Collect all facts about one skill and decide the verdict. */
export async function vetSkill(source, skill, { fetch: fetchImpl = globalThis.fetch } = {}) {
  const page = `${apiBase()}/${encodePath(source)}/${encodeURIComponent(skill)}`;
  const result = {
    source,
    skill,
    page,
    verdict: 'no-data',
    reasons: [],
    audits: null,
    auditError: null,
    repo: null,
    repoError: null,
    skillFolder: null,
    files: null,
    findings: [],
  };

  try {
    const data = await getJson(
      fetchImpl,
      `${apiBase()}/api/v1/skills/audit/${encodePath(source)}/${encodeURIComponent(skill)}`
    );
    result.audits = Array.isArray(data?.audits) ? data.audits.map(normalizeAudit) : [];
  } catch (error) {
    result.auditError = String(error?.message ?? error);
  }

  if (!isGitHubSource(source)) {
    result.repoError = 'not a GitHub owner/repo source: check who owns it before trusting it';
  } else {
    const [owner, repo] = source.split('/');
    const headers = githubHeaders();
    try {
      const info = await getJson(fetchImpl, `https://api.github.com/repos/${owner}/${repo}`, headers);
      result.repo = {
        url: info.html_url ?? `https://github.com/${owner}/${repo}`,
        stars: info.stargazers_count,
        pushedAt: info.pushed_at,
        archived: Boolean(info.archived),
        license: info.license?.spdx_id ?? null,
        defaultBranch: info.default_branch ?? 'HEAD',
      };
      const tree = await getJson(
        fetchImpl,
        `https://api.github.com/repos/${owner}/${repo}/git/trees/${encodeURIComponent(result.repo.defaultBranch)}?recursive=1`,
        headers
      );
      const paths = (tree.tree ?? []).filter((e) => e.type === 'blob').map((e) => e.path);
      if (tree.truncated) result.repoError = 'repository tree truncated by GitHub: file list may be incomplete';
      const readSkillMd = (path) =>
        getText(
          fetchImpl,
          `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(result.repo.defaultBranch)}/${encodePath(path)}`,
          { 'User-Agent': 'vet-skill' }
        ).catch(() => null);
      const folder = await findSkillFolder(paths, skill, readSkillMd);
      if (folder === null) {
        result.repoError = `no SKILL.md named "${skill}" found in the repository`;
      } else {
        result.skillFolder = folder;
        // A root SKILL.md means the whole repository is the skill.
        const prefix = folder ? `${folder}/` : '';
        result.files = classifyFiles(prefix ? paths.filter((p) => p.startsWith(prefix)) : paths);
      }
    } catch (error) {
      result.repoError = `repository data unavailable: ${String(error?.message ?? error)}`;
    }
  }

  const decided = verdict({ audits: result.audits, files: result.files, repo: result.repo });
  result.verdict = decided.verdict;
  result.reasons = decided.reasons;
  if (result.auditError) result.reasons.push(`audit lookup failed (${result.auditError}): read ${page}`);
  result.findings = (result.audits ?? [])
    .filter(isFlagged)
    .map((a) => `${page}/security/${encodeURIComponent(a.slug ?? a.provider)}`);
  return result;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

export function formatSummary(r) {
  const lines = [`${r.source}@${r.skill}`, `Verdict: ${r.verdict}`];
  for (const reason of r.reasons) lines.push(`  - ${reason}`);

  if (r.audits?.length) {
    lines.push(
      'Audits: ' +
        r.audits
          .map((a) => `${a.provider} ${a.status ?? '?'}${a.risk ? ` (${a.risk})` : ''}${isFlagged(a) ? ' [flagged]' : ''}`)
          .join(' · ')
    );
  } else {
    lines.push(`Audits: none${r.auditError ? ` (${r.auditError})` : ''}`);
  }

  if (r.repo) {
    lines.push(
      `Repository: ${r.repo.url} · ${r.repo.stars} stars · last push ${String(r.repo.pushedAt).slice(0, 10)}` +
        ` · license ${r.repo.license ?? 'none'}${r.repo.archived ? ' · ARCHIVED' : ''}`
    );
  }
  if (r.repoError) lines.push(`Repository: ${r.repoError}`);
  if (r.files) {
    lines.push(
      `Skill folder: ${r.skillFolder || '(repository root)'} · ${r.files.instructions.length} instructions/data,` +
        ` ${r.files.assets.length} assets, ${r.files.other.length} other`
    );
    if (r.files.other.length) lines.push(`  other files: ${r.files.other.join(', ')}`);
  }
  lines.push(`Page: ${r.page}`);
  for (const url of r.findings) lines.push(`Findings: ${url}`);
  return lines.join('\n');
}

async function main(argv) {
  const args = argv.filter((a) => a !== '--json');
  const json = argv.includes('--json');
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(USAGE);
    return 0;
  }
  if (args.length !== 2) {
    console.error(USAGE);
    return 1;
  }
  const [source, skill] = args;
  const result = await vetSkill(source, skill);
  console.log(json ? JSON.stringify(result, null, 2) : formatSummary(result));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
