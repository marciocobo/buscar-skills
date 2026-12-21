#!/usr/bin/env node
// PreToolUse hook for Claude Code: ask the user before any Bash command that
// installs agent skills through the `skills` CLI.
//
// Inside an agent the CLI forces --yes and installs even when a security audit
// flags the skill, so this hook is the confirmation that does not depend on the
// model following the buscar-skills instructions.
//
// Usage as a hook: reads the hook JSON on stdin. When the command installs
// skills it prints a PreToolUse decision: "ask" in modes where the user sees
// permission prompts, "deny" in modes where nobody would (auto, dontAsk,
// bypassPermissions), telling the agent to hand the command to the user.
// Prints nothing for any other command.
// Usage as a module: import { shouldAsk, decide } from './guard-skills-install.mjs'.

import { pathToFileURL } from 'node:url';

const OPERATORS = new Set(['&&', '||', ';', '|', '&', '\n', '(', ')']);
const PREFIX_COMMANDS = new Set(['sudo', 'env', 'command', 'exec', 'time', 'nohup', 'nice']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish']);

/** Split a shell command into words and operator tokens, honoring quotes. */
export function tokenize(command) {
  const tokens = [];
  let word = '';
  let hasWord = false;
  const push = () => {
    if (hasWord) tokens.push({ word });
    word = '';
    hasWord = false;
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    const next = command[i + 1];

    if (ch === "'") {
      const end = command.indexOf("'", i + 1);
      const stop = end === -1 ? command.length : end;
      word += command.slice(i + 1, stop);
      hasWord = true;
      i = stop;
    } else if (ch === '"') {
      let j = i + 1;
      while (j < command.length && command[j] !== '"') {
        if (command[j] === '\\' && j + 1 < command.length) j++;
        word += command[j];
        j++;
      }
      hasWord = true;
      i = j;
    } else if (ch === '\\' && next !== undefined) {
      if (next !== '\n') word += next;
      hasWord = hasWord || next !== '\n';
      i++;
    } else if (ch === '$' && next === '(') {
      push();
      tokens.push({ op: '(' });
      i++;
    } else if (ch === '`') {
      push();
      tokens.push({ op: '(' });
    } else if ((ch === '&' || ch === '|') && next === ch) {
      push();
      tokens.push({ op: ch + ch });
      i++;
    } else if (OPERATORS.has(ch)) {
      push();
      tokens.push({ op: ch });
    } else if (ch === ' ' || ch === '\t' || ch === '\r') {
      push();
    } else if (ch === '#' && !hasWord) {
      // Comment until end of line.
      const end = command.indexOf('\n', i);
      i = end === -1 ? command.length : end - 1;
    } else {
      word += ch;
      hasWord = true;
    }
  }
  push();
  return tokens;
}

/** Group tokens into simple commands (arrays of words). */
function simpleCommands(tokens) {
  const commands = [];
  let current = [];
  for (const token of tokens) {
    if (token.op !== undefined) {
      if (current.length) commands.push(current);
      current = [];
    } else {
      current.push(token.word);
    }
  }
  if (current.length) commands.push(current);
  return commands;
}

const isSkillsPackage = (word) => /^skills(@[^\s]+)?$/.test(word);
const isSkillsBinary = (word) => /(^|\/)skills$/.test(word);

/** Return the arguments after the `skills` executable, or null if it is not a skills call. */
function skillsArgs(words) {
  let i = 0;
  // Drop leading prefixes and VAR=value assignments.
  while (i < words.length) {
    const w = words[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) i++;
    else if (PREFIX_COMMANDS.has(w)) {
      i++;
      while (i < words.length && words[i].startsWith('-')) i++;
    } else break;
  }
  const head = words[i];
  if (head === undefined) return null;

  const findPackage = (start) => {
    let j = start;
    while (j < words.length && (words[j].startsWith('-') || words[j] === '--')) {
      // npx -p <pkg> / --package <pkg> take a value.
      if (words[j] === '-p' || words[j] === '--package') j++;
      j++;
    }
    if (j < words.length && isSkillsPackage(words[j])) {
      let k = j + 1;
      if (words[k] === '--') k++;
      return words.slice(k);
    }
    return null;
  };

  if (head === 'npx' || head === 'bunx' || head === 'pnpx') return findPackage(i + 1);
  if ((head === 'pnpm' || head === 'yarn' || head === 'bun') && ['dlx', 'x'].includes(words[i + 1])) {
    return findPackage(i + 2);
  }
  if (head === 'npm' && ['exec', 'x'].includes(words[i + 1])) return findPackage(i + 2);
  if (isSkillsBinary(head)) return words.slice(i + 1);
  return null;
}

const hasFlag = (args, ...flags) =>
  args.some((a) => flags.some((f) => a === f || a.startsWith(`${f}=`)));

/** Decide whether a `skills` invocation (its arguments) writes skills to disk. */
export function installReason(args) {
  const [sub, ...rest] = args;
  if (!sub || hasFlag(args, '--help', '-h', '--version', '-v')) return null;
  switch (sub) {
    case 'add':
    case 'a':
      return hasFlag(rest, '--list', '-l') ? null : `skills ${sub} installs skills`;
    case 'install':
    case 'i':
      if (hasFlag(rest, '--dry-run')) return null;
      return rest.some((a) => !a.startsWith('-'))
        ? `skills ${sub} <source> installs skills`
        : `skills ${sub} restores skills from skills-lock.json`;
    case 'use':
      return hasFlag(rest, '--agent', '-a')
        ? 'skills use --agent launches an agent that follows a third-party skill'
        : null;
    case 'sync':
      return hasFlag(rest, '--dry-run') ? null : 'skills sync installs skills from dependencies';
    case 'update':
    case 'upgrade':
      return `skills ${sub} replaces installed skills with new upstream content`;
    default:
      return null;
  }
}

/**
 * Return a reason string when the shell command installs agent skills through
 * the skills CLI, or null when it does not.
 */
export function shouldAsk(command, depth = 0) {
  if (typeof command !== 'string' || depth > 3) return null;
  for (const words of simpleCommands(tokenize(command))) {
    // sh -c "..." / bash -lc "...": inspect the inner script.
    if (SHELLS.has(words[0]?.split('/').pop())) {
      const c = words.findIndex((w, idx) => idx > 0 && /^-[a-z]*c[a-z]*$/.test(w));
      if (c !== -1 && words[c + 1] !== undefined) {
        const inner = shouldAsk(words[c + 1], depth + 1);
        if (inner) return inner;
      }
      continue;
    }
    const args = skillsArgs(words);
    if (args) {
      const reason = installReason(args);
      if (reason) return reason;
    }
  }
  return null;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

/** Permission modes in which an "ask" decision does not reach a human. */
export const UNATTENDED_MODES = new Set(['auto', 'dontAsk', 'bypassPermissions']);

/**
 * Build the PreToolUse output for a hook input, or null to stay silent.
 * Installs get "ask" when the user sees prompts and "deny" when nobody would.
 */
export function decide(input) {
  if (input?.tool_name !== 'Bash') return null;
  const command = input?.tool_input?.command;
  const reason = shouldAsk(command);
  if (!reason) return null;

  const risk =
    'Inside an agent the skills CLI skips every confirmation, including flagged security audits.';
  if (UNATTENDED_MODES.has(input?.permission_mode)) {
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason:
          `Blocked: ${reason}. ${risk} In permission mode "${input.permission_mode}" ` +
          'no one would confirm it, so do not retry or rephrase this command. ' +
          'Give the user the exact command and ask them to run it themselves, ' +
          `for example by typing: ! ${String(command).trim()}`,
      },
    };
  }
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'ask',
      permissionDecisionReason: `${reason}. ${risk} Approve only a skill you have reviewed.`,
    },
  };
}

async function main() {
  let input;
  try {
    input = JSON.parse(await readStdin());
  } catch {
    return; // Not hook input: stay out of the way.
  }
  const output = decide(input);
  if (output) process.stdout.write(JSON.stringify(output) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
