import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { decide, shouldAsk } from './guard-skills-install.mjs';

const HOOK = fileURLToPath(new URL('./guard-skills-install.mjs', import.meta.url));

const MUST_ASK = [
  'npx skills add x',
  'npx -y skills@latest a x',
  'npx skills i x',
  'npx skills install',
  'bunx skills add x',
  'pnpm dlx skills add x',
  'skills add x',
  'cd a && npx skills add x -g -y',
  'npx skills use x@y --agent claude-code',
  'npx skills sync',
  // Extra forms covered by the same rule.
  'npx --yes skills@1.11.0 add owner/repo --skill foo',
  'DISABLE_TELEMETRY=1 npx skills add x',
  'yarn dlx skills add x',
  'npm exec skills -- add x',
  './node_modules/.bin/skills add x',
  'bash -c "npx skills add x"',
  'echo start; npx skills add x | tee log.txt',
  'npx skills use x@y -a claude-code',
  'npx skills update',
  'npx skills add https://github.com/o/r --skill s',
];

const MUST_NOT_ASK = [
  'npx skills find react',
  'npx skills list -g',
  'npx skills add x --list',
  'npx skills use x@y',
  'npx skills sync --dry-run',
  'echo skills add',
  'git add skills/',
  // Extra read-only or unrelated forms.
  'npx skills add x -l',
  'npx skills add --help',
  'npx skills check',
  'npx skills ls --json',
  'npx skills install --dry-run',
  'npm install skills',
  'grep -r "npx skills add" .',
  'cat buscar-skills/SKILL.md # npx skills add x',
  'npx other-skills add x',
];

for (const command of MUST_ASK) {
  test(`asks: ${command}`, () => {
    assert.ok(shouldAsk(command), `expected a reason for: ${command}`);
  });
}

for (const command of MUST_NOT_ASK) {
  test(`does not ask: ${command}`, () => {
    assert.equal(shouldAsk(command), null);
  });
}

function runHook(input) {
  return spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8' });
}

test('hook mode prints an ask decision for an install', () => {
  const result = runHook(
    JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'npx skills add owner/repo' } })
  );
  assert.equal(result.status, 0);
  const output = JSON.parse(result.stdout);
  assert.equal(output.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(output.hookSpecificOutput.permissionDecision, 'ask');
  assert.match(output.hookSpecificOutput.permissionDecisionReason, /skills add/);
});

test('hook mode prints nothing for a read-only command', () => {
  const result = runHook(
    JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'npx skills find react' } })
  );
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
});

test('hook mode ignores other tools and malformed input', () => {
  assert.equal(runHook(JSON.stringify({ tool_name: 'Read', tool_input: {} })).stdout, '');
  const bad = runHook('not json');
  assert.equal(bad.status, 0);
  assert.equal(bad.stdout, '');
});

const install = { tool_name: 'Bash', tool_input: { command: 'npx skills add owner/repo' } };

for (const mode of ['default', 'plan', 'acceptEdits', undefined]) {
  test(`asks the user in permission mode ${mode ?? '(missing)'}`, () => {
    const output = decide({ ...install, permission_mode: mode });
    assert.equal(output.hookSpecificOutput.permissionDecision, 'ask');
  });
}

for (const mode of ['auto', 'dontAsk', 'bypassPermissions']) {
  test(`denies and hands the command to the user in permission mode ${mode}`, () => {
    const output = decide({ ...install, permission_mode: mode });
    assert.equal(output.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(output.hookSpecificOutput.permissionDecisionReason, /! npx skills add owner\/repo/);
    assert.match(output.hookSpecificOutput.permissionDecisionReason, /do not retry/);
  });
}

test('read-only commands stay silent in every mode', () => {
  for (const mode of ['default', 'auto', 'bypassPermissions']) {
    assert.equal(
      decide({ tool_name: 'Bash', tool_input: { command: 'npx skills find react' }, permission_mode: mode }),
      null
    );
  }
});

test('hook mode denies an install in auto mode', () => {
  const result = runHook(JSON.stringify({ ...install, permission_mode: 'auto' }));
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, 'deny');
});
