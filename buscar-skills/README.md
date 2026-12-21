# buscar-skills

A skill that helps an agent find other skills on [skills.sh](https://skills.sh), vet them before recommending them, and install them only with the user's consent.

## Install

Requires [Node.js](https://nodejs.org) 22.20 or later (`node --version`).

### 1. Install the skill

```bash
# Every project (~/.claude/skills/)
npx skills add marciocobo/buscar-skills --skill buscar-skills -a claude-code -g

# Or this project only (.claude/skills/, recorded in skills-lock.json)
npx skills add marciocobo/buscar-skills --skill buscar-skills -a claude-code
```

For another agent, replace `claude-code` with its ID (`cursor`, `codex`, ...). Then open a new agent session and ask, for example, "is there a skill for Playwright tests?".

Avoid keeping another skill that also searches for skills: both would answer the same requests, and the other one may install without asking.

### 2. Turn on the install guard (recommended)

The guard is a Claude Code hook that stops skills from being installed without your decision, even if the model ignores the instructions. It is not part of the skill, so set it up once. Download it:

```bash
mkdir -p ~/.claude/hooks
curl -fsSL https://raw.githubusercontent.com/marciocobo/buscar-skills/main/.claude/hooks/guard-skills-install.mjs -o ~/.claude/hooks/guard-skills-install.mjs
```

Then merge this into `~/.claude/settings.json`, keeping any settings and hooks you already have:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "node \"$HOME/.claude/hooks/guard-skills-install.mjs\"",
            "timeout": 10
          }
        ]
      }
    ]
  }
}
```

### Update or remove

```bash
npx skills update buscar-skills -g    # drop -g if you installed it in one project
npx skills remove buscar-skills -g
```

To turn off the guard, delete its entry from `~/.claude/settings.json`.

## What it does

You ask in plain language, and the agent follows these steps:

1. **Checks what you already have.** If an installed skill covers the need, it says so and stops.
2. **Searches** skills.sh with several queries, without sending client names or private data.
3. **Vets** up to three candidates: security audits, files, content and publisher.
4. **Recommends** one, with the evidence and the exact command.
5. **Installs only if you approve**, then explains how to update or remove it.

| You ask | What the agent should do |
| --- | --- |
| "Is there a skill for Playwright tests?" | Searches, vets and presents options. Installs nothing, only asks. |
| "Install the best React skill in this project" | Vets, names its choice and the scope, and only then installs. |
| "I want the official skill for tool X" | Checks who published each option, and warns when a name imitates the vendor but the publisher is someone else. |
| "Find a skill for our client Acme's report, I need it once" | Searches `report generation`, without "Acme", and offers a one-off use without installing. |
| "Install a good skill" | Asks for which task before searching. |

## Why it exists

Installing a skill means giving third-party instructions, and sometimes code, the agent's permissions. The skills CLI (checked with version 1.11.0) leaves that decision to whoever runs it:

- **Inside an agent it does not ask.** When the CLI detects an agent, it turns on `--yes` by itself.
- **Security audits do not block an install.** A flagged audit only changes the default answer of a prompt that `--yes` skips.
- **Anyone can publish.** A name can imitate a known vendor, and descriptions are written by the publisher.
- **An empty search can be a network error.** The CLI shows API failures as "No skills found".

`buscar-skills` covers those gaps with instructions, a vetting script and an install guard.

## Files

```
buscar-skills/
├── SKILL.md                 # the workflow the agent follows
├── references/vetting.md    # verdict table, red flags, fallback commands
├── scripts/vet-skill.mjs    # deterministic vetting script (no dependencies)
└── scripts/vet-skill.test.mjs
```

The install guard hook lives outside the skill folder, in this repository's `.claude/hooks/`.

## The vetting script

```bash
node buscar-skills/scripts/vet-skill.mjs <source> <skill> [--json]
```

`<source>` is what comes before `@` in `npx skills find` output. The script reads the skills.sh audits, the GitHub repository and the skill's file list, then prints one verdict: `approved`, `review`, `blocked` or `no-data` (meanings in [references/vetting.md](references/vetting.md)). It never installs anything or runs the content it evaluates.

Illustrative output, with fictional names and numbers:

```
$ node buscar-skills/scripts/vet-skill.mjs example-org/agent-skills react-performance
example-org/agent-skills@react-performance
Verdict: review
  - flagged by Snyk fail high: Risk: HIGH · 2 issues
Audits: Gen Agent Trust Hub pass (safe) · Socket pass · Snyk fail (high) [flagged]
Repository: https://github.com/example-org/agent-skills · 8000 stars · last push 2026-12-01 · license MIT
Skill folder: skills/react-performance · 12 instructions/data, 0 assets, 0 other
Page: https://skills.sh/example-org/agent-skills/react-performance
Findings: https://skills.sh/example-org/agent-skills/react-performance/security/snyk
```

## How the install guard works

The skill's instructions are the first line of defense. The second one does not depend on the model: a Claude Code `PreToolUse` hook, `.claude/hooks/guard-skills-install.mjs`, that catches every Bash command that writes skills through the CLI. That covers `add`/`a` (except `--list`), `install`/`i`, `use --agent`, `sync` (except `--dry-run`) and `update`/`upgrade`, through `npx` (with or without `-y` or `@version`), `bunx`, `pnpm dlx`, `yarn dlx`, `npm exec`, a direct `skills` binary, chained commands and `sh -c`.

What it does depends on the permission mode:

| Permission mode | Hook decision | What happens |
| --- | --- | --- |
| `default`, `plan`, `acceptEdits` | `ask` | Claude Code asks you to confirm the command. |
| `auto`, `dontAsk`, `bypassPermissions` | `deny` | The command is blocked, because nobody would see the prompt. The agent is told to give you the exact command to run yourself, for example by typing `! npx skills add ...`. |

It is already active in this repository through `.claude/settings.json`. To set it up for all your projects, see [step 2 of Install](#2-turn-on-the-install-guard-recommended).

A simpler alternative without a hook is `permissions.ask` rules. They are weaker: you need one rule per form, they do not catch chained commands, they also prompt for `add --list`, and in auto mode the prompt is decided automatically rather than by you.

```json
{
  "permissions": {
    "ask": [
      "Bash(npx skills add *)",
      "Bash(npx skills a *)",
      "Bash(npx skills install *)",
      "Bash(npx skills i *)",
      "Bash(npx -y skills add *)",
      "Bash(npx -y skills@latest add *)",
      "Bash(npx skills@latest add *)"
    ]
  }
}
```

## Requirements and limits

- Node.js 22.20 or later for the skills CLI. The script and hook have no dependencies.
- `GITHUB_TOKEN` or `GH_TOKEN` (optional) raises the GitHub API limit from 60 requests an hour.
- The script reads two skills.sh endpoints that the CLI uses but that are not part of the documented API: `/api/v1/skills/audit/<source>/<skill>` and, in the fallback docs, `/api/search`. If they change, the script returns `no-data` (never `approved`) and the skill falls back to the skill page.
- Audits come from third parties and can be wrong either way. A skill can also change after you vet it: pin a commit (`owner/repo@<sha>`) and use `npx skills check`.

## Tests

```bash
node --test buscar-skills/scripts/    # vetting script, offline
node --test .claude/hooks/          # install guard
```

## License

[MIT](LICENSE), Copyright (c) 2026 Marcio Cobo.

See also the [third-party notices](THIRD_PARTY_NOTICES.md).
