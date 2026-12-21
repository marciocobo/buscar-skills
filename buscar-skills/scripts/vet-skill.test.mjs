import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyFiles,
  findSkillFolder,
  frontmatterName,
  isFlagged,
  isGitHubSource,
  normalizeAudit,
  verdict,
  vetSkill,
} from './vet-skill.mjs';

// Shape returned by https://skills.sh/api/v1/skills/audit/example-org/skills/sample-skill (Dec 2026).
const ONE_FLAGGED_AUDIT = [
  { provider: 'Gen Agent Trust Hub', slug: 'agent-trust-hub', status: 'pass', riskLevel: 'SAFE' },
  { provider: 'Socket', slug: 'socket', status: 'pass', summary: 'No alerts' },
  { provider: 'Snyk', slug: 'snyk', status: 'fail', summary: 'Risk: CRITICAL · 4 issues', riskLevel: 'CRITICAL' },
  { provider: 'Runlayer', slug: 'runlayer', status: 'pass', riskLevel: 'NONE' },
].map(normalizeAudit);

const ALL_PASS = [
  { provider: 'Gen Agent Trust Hub', slug: 'agent-trust-hub', status: 'pass', riskLevel: 'SAFE' },
  { provider: 'Socket', slug: 'socket', status: 'pass' },
  { provider: 'Snyk', slug: 'snyk', status: 'pass', riskLevel: 'NONE' },
].map(normalizeAudit);

const NO_CODE = classifyFiles(['skills/a/SKILL.md', 'skills/a/rules/one.md', 'skills/a/metadata.json']);

test('isFlagged follows the CLI rule', () => {
  assert.equal(isFlagged(normalizeAudit({ status: 'pass', riskLevel: 'SAFE' })), false);
  assert.equal(isFlagged(normalizeAudit({ status: 'pass', riskLevel: 'LOW' })), false);
  assert.equal(isFlagged(normalizeAudit({ status: 'warn' })), true);
  assert.equal(isFlagged(normalizeAudit({ status: 'fail' })), true);
  assert.equal(isFlagged(normalizeAudit({ status: 'pass', riskLevel: 'MEDIUM' })), true);
  assert.equal(isFlagged(normalizeAudit({ risk: 'high' })), true);
  assert.equal(isFlagged(normalizeAudit({ status: 'pass', alerts: 2 })), true);
  assert.equal(isFlagged(undefined), false);
});

test('one flagged auditor (Snyk fail, CRITICAL) gives review', () => {
  const result = verdict({ audits: ONE_FLAGGED_AUDIT, files: NO_CODE, repo: { archived: false } });
  assert.equal(result.verdict, 'review');
  assert.match(result.reasons[0], /Snyk/);
});

test('two flagged auditors give blocked', () => {
  const audits = [
    ...ALL_PASS.slice(0, 1),
    normalizeAudit({ provider: 'Socket', status: 'warn', alerts: 3 }),
    normalizeAudit({ provider: 'Snyk', status: 'fail', riskLevel: 'HIGH' }),
  ];
  assert.equal(verdict({ audits, files: NO_CODE, repo: { archived: false } }).verdict, 'blocked');
});

test('all audits pass and no code give approved', () => {
  assert.equal(verdict({ audits: ALL_PASS, files: NO_CODE, repo: { archived: false } }).verdict, 'approved');
});

test('failed or empty audit lookup gives no-data', () => {
  assert.equal(verdict({ audits: null, files: NO_CODE, repo: { archived: false } }).verdict, 'no-data');
  assert.equal(verdict({ audits: [], files: NO_CODE, repo: { archived: false } }).verdict, 'no-data');
});

test('a skill folder with a .sh file gives review', () => {
  const files = classifyFiles(['s/SKILL.md', 's/scripts/setup.sh']);
  const result = verdict({ audits: ALL_PASS, files, repo: { archived: false } });
  assert.equal(result.verdict, 'review');
  assert.match(result.reasons.join(' '), /setup\.sh/);
});

test('an archived repository gives review', () => {
  const result = verdict({ audits: ALL_PASS, files: NO_CODE, repo: { archived: true } });
  assert.equal(result.verdict, 'review');
  assert.match(result.reasons.join(' '), /archived/);
});

test('classifyFiles separates instructions, assets and other files', () => {
  const groups = classifyFiles(['a/SKILL.md', 'a/data.yaml', 'a/logo.png', 'a/run.py', 'a/bin/tool', 'a/x.zip']);
  assert.deepEqual(groups.instructions, ['a/SKILL.md', 'a/data.yaml']);
  assert.deepEqual(groups.assets, ['a/logo.png']);
  assert.deepEqual(groups.other, ['a/run.py', 'a/bin/tool', 'a/x.zip']);
});

test('frontmatterName reads the name field', () => {
  assert.equal(frontmatterName('---\nname: example-react-best-practices\ndescription: x\n---\n# T'), 'example-react-best-practices');
  assert.equal(frontmatterName('---\nname: "quoted"\n---'), 'quoted');
  assert.equal(frontmatterName('# no frontmatter'), null);
});

test('findSkillFolder finds a skill whose folder name differs from its name', async () => {
  const tree = [
    'README.md',
    'skills/deploy-app/SKILL.md',
    'skills/react-best-practices/SKILL.md',
    'skills/react-best-practices/rules/a.md',
  ];
  const names = {
    'skills/deploy-app/SKILL.md': 'deploy-app',
    'skills/react-best-practices/SKILL.md': 'example-react-best-practices',
  };
  const read = async (path) => `---\nname: ${names[path]}\n---\n`;
  assert.equal(await findSkillFolder(tree, 'example-react-best-practices', read), 'skills/react-best-practices');
  assert.equal(await findSkillFolder(tree, 'missing-skill', read), null);
});

test('findSkillFolder returns "" for a single-skill repository', async () => {
  const read = async () => '---\nname: solo\n---\n';
  assert.equal(await findSkillFolder(['SKILL.md', 'scripts/a.sh'], 'solo', read), '');
});

test('isGitHubSource tells owner/repo from domains', () => {
  assert.equal(isGitHubSource('example-org/agent-skills'), true);
  assert.equal(isGitHubSource('example-react.example.com'), false);
  assert.equal(isGitHubSource('https://github.com/a/b'), false);
});

// Offline end-to-end with a fake fetch: no network access.
function fakeFetch(routes) {
  return async (url) => {
    const route = Object.keys(routes).find((prefix) => url.startsWith(prefix));
    if (!route) return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
    const body = routes[route];
    if (body instanceof Error) throw body;
    return {
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    };
  };
}

test('vetSkill end to end: approved skill in a renamed folder', async () => {
  const fetch = fakeFetch({
    'https://skills.sh/api/v1/skills/audit/example-org/agent-skills/example-react-best-practices': {
      audits: [
        { provider: 'Gen Agent Trust Hub', slug: 'agent-trust-hub', status: 'pass', riskLevel: 'SAFE' },
        { provider: 'Snyk', slug: 'snyk', status: 'pass', riskLevel: 'NONE' },
      ],
    },
    'https://api.github.com/repos/example-org/agent-skills/git/trees/': {
      tree: [
        { type: 'blob', path: 'skills/react-best-practices/SKILL.md' },
        { type: 'blob', path: 'skills/react-best-practices/rules/a.md' },
        { type: 'blob', path: 'skills/other/SKILL.md' },
        { type: 'blob', path: 'packages/build/src/build.ts' },
      ],
    },
    'https://api.github.com/repos/example-org/agent-skills': {
      html_url: 'https://github.com/example-org/agent-skills',
      stargazers_count: 36083,
      pushed_at: '2026-12-11T12:34:38Z',
      archived: false,
      license: null,
      default_branch: 'main',
    },
    'https://raw.githubusercontent.com/example-org/agent-skills/main/skills/react-best-practices/SKILL.md':
      '---\nname: example-react-best-practices\n---\n',
    'https://raw.githubusercontent.com/example-org/agent-skills/main/skills/other/SKILL.md':
      '---\nname: other\n---\n',
  });
  const result = await vetSkill('example-org/agent-skills', 'example-react-best-practices', { fetch });
  assert.equal(result.verdict, 'approved');
  assert.equal(result.skillFolder, 'skills/react-best-practices');
  assert.equal(result.files.instructions.length, 2);
  assert.equal(result.files.other.length, 0, 'files outside the skill folder are not counted');
  assert.equal(result.repo.stars, 36083);
});

test('vetSkill end to end: audit lookup failure gives no-data and points to the page', async () => {
  const fetch = fakeFetch({ 'https://skills.sh/api/v1/skills/audit/': new Error('network down') });
  const result = await vetSkill('example-react.example.com', 'react-best-practices', { fetch });
  assert.equal(result.verdict, 'no-data');
  assert.match(result.auditError, /network down/);
  assert.match(result.repoError, /not a GitHub/);
  assert.match(result.reasons.join(' '), /https:\/\/skills\.sh\/example-react\.example\.com\/react-best-practices/);
});

test('vetSkill end to end: flagged auditor links to its findings page', async () => {
  const fetch = fakeFetch({
    'https://skills.sh/api/v1/skills/audit/example-org/skills/sample-skill': {
      audits: [
        { provider: 'Socket', slug: 'socket', status: 'pass' },
        { provider: 'Snyk', slug: 'snyk', status: 'fail', riskLevel: 'CRITICAL' },
      ],
    },
  });
  const result = await vetSkill('example-org/skills', 'sample-skill', { fetch });
  assert.equal(result.verdict, 'review');
  assert.deepEqual(result.findings, ['https://skills.sh/example-org/skills/sample-skill/security/snyk']);
  assert.match(result.repoError, /repository data unavailable/);
});
