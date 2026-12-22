# Plugins: the plan that replaces patches

Status: a plan, 22 Dec 2026 (thread eef61e14). Nothing here is built. Mike has
decided that patches go and plugins replace them. The rest is a proposal, from
a council of Codex, Grok and Gemini and then a look at Mike's own patches.

## What a plugin is for

A plugin can add things you see (buttons, side panels, badges), things that
happen (a check after a turn, setting up a worktree) and things agents use
(skills, MCP servers). One plugin can hold any mix.

Rules everything below follows:

1. **Opening a repo never runs its code.** A repo can suggest plugins. You
   install them, on a screen that says what they do.
2. **What you approved is what runs.** A plugin runs from a read-only copy of
   the exact files you approved.
3. **A plugin needn't be published.** A folder on your computer or in a repo is
   as good as one from the directory.
4. **The directory never vouches for anything.**
5. **A plugin written today still works in two years**, and one written for a
   newer Threadbear says plainly what an older one can't do.

## The package

The Agent Plugins folder Threadbear already loads (`runner/src/agent-plugins.ts`),
with one section of ours in the place the specification keeps for clients:

```text
walkies-stats/
├── plugin.json
├── skills/                      optional, as now
├── mcp.json                     optional, as now
└── app.mikecann.threadbear/     our files (the spec names the folder after the namespace)
    ├── ui.json                  what it adds: data, read without running anything
    └── stats.mjs                the program behind a live panel, if it has one
```

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "walkies-stats",
  "version": "1.2.0",
  "extensions": {
    "app.mikecann.threadbear": {
      "api": 1,
      "ui": "app.mikecann.threadbear/ui.json"
    }
  }
}
```

It stays on the 1.0.0 schema, as copies of Threadbear already out there refuse
any other. The namespace is a domain Mike owns, as the specification asks.

A plugin holding only our section must need approval. Today a plugin with no
skills or servers gets no digest and turns on as it's added
(`agent-plugins.ts`, "What trusting it binds"), harmless only because the
section is ignored.

## What it can add (API 1)

`ui.json` is a list of contributions. Each has an `id` that never changes, as
your settings and other plugins may refer to it.

| Kind | What it is | Runs code? |
| --- | --- | --- |
| `button` | A chip above the message box: a `url`, a `prompt`, or a `run` command | Only when pressed, and only `run` |
| `panel` with `url` | A web page beside the thread | No |
| `panel` with `read` | Rows, a badge and a summary from the plugin's program | Yes |
| `afterTurn` | A command after a turn that changed matching files | Yes, by itself |
| `worktree` | Setup, check and teardown for new worktrees | Yes, by itself |

```json
{
  "contributions": [
    { "id": "site", "kind": "button", "title": "Website", "url": "https://example.com" },
    {
      "id": "stats", "kind": "panel", "title": "Walkies stats", "icon": "chart.bar",
      "read": { "program": "stats.mjs", "cacheMs": 300000 },
      "where": { "repo": true }
    },
    {
      "id": "typecheck", "kind": "afterTurn", "title": "Runner typecheck",
      "run": ["npx", "tsc", "--noEmit", "-p", "runner"],
      "edited": "runner/src/**/*.ts", "tell": "failures"
    }
  ]
}
```

`where` says which threads it's for without running anything: this plugin's
own repo, a file name such as `*.tandem`, a project, a platform. A live
condition ("only while a release is waiting") comes from the program.

**Row toggles wait.** The council had them in the first version. None of Mike's
20 patches uses one, so they're API 1.1.

### Live panels

Threadbear starts the program, writes one JSON message to it and reads one back:

```json
{ "api": 1, "method": "read", "contribution": "stats", "cwd": "/…/walkies", "thread": { "id": "…", "title": "…" }, "features": ["rows", "badge", "summary"] }
```

```json
{ "api": 1, "show": true, "badge": 2, "summary": ["41 people"], "items": [{ "title": "41 people", "icon": "person.2" }] }
```

- **One answer for everything.** Rows, badge, summary and whether to show come
  back together. Patches ask for each separately, which is why so many of
  Mike's have the same hand-written cache.
- **Threadbear keeps the answer** for `cacheMs`, and callers who ask meanwhile
  share the run in progress.
- **The program may be stopped after any answer.** The first version starts it
  each time. Keeping it alive later then breaks nobody.
- **Any language.** `.mjs` and `.ts` run on Threadbear's own Node. We give out
  a small helper file to copy in, so an author writes one function and never
  sees the messages.
- **Rows are data, not drawing.** Every app can draw them, so the phone and
  website can show the same panel later without the plugin changing.

### What this protects, honestly

A separate process means a broken plugin can't crash Threadbear or change its
memory. It is **not** a sandbox: the program runs as you and can read your
files. The approval screen says so. API 1 has no permission switches, as we
couldn't enforce them, and a switch that does nothing is worse than none.

## Versions

- **`api`** is a whole number. Additions never change it.
- **Features have names** (`rows`, `badge`, `toggle`). A contribution can list
  `needs` (without these it's off, and Threadbear says why) and `uses` (nice to
  have). The program is told what this Threadbear has.
- **Old plugin, new Threadbear:** API 1 is kept for at least two years after an
  API 2, with a recorded plugin from each version in the tests.
- **New plugin, old Threadbear:** it skips what it doesn't know, one
  contribution at a time, and says so. The rest works.
- **A Threadbear from before all this** ignores our section and loads the skills
  and MCP servers. In the 1 Dec 2026 release, read but not run, servers wait
  for trust but skills turn on straight away.
- **Trying something out:** a feature named `x-…` works only from a local
  folder, never from the directory, and can change or go without notice.
- **Retiring something:** a warning to its author's users for 12 months, and
  what to use instead.

## Where plugins come from

| | A folder on your computer | Inside a repo | The directory |
| --- | --- | --- | --- |
| How it's found | You add it | `.threadbear/plugins.json` suggests it | You look, or a repo suggests it |
| What's approved | The exact files | The exact files | The exact files, at one commit |
| A new version | Asks, with what changed | Asks, with what changed | Offered, never automatic |

`.threadbear/plugins.json` is only ever read as data:

```json
{ "suggests": [
  { "path": "./tools/walkies-stats", "why": "Live numbers from production" },
  { "directory": "mikecann/storybook", "why": "Our component gallery" }
] }
```

**Branches.** A plugin inside a repo can differ between worktrees. A thread uses
its own worktree's version once that version is approved, and until then the
last approved one. The panel says when it's showing an older version.

**After-turn checks and worktree setup** use scripts in the repo, not in the
plugin. The approval lists those scripts, and a changed one asks again before
it runs by itself, as patches do now. So `script-trust.ts` stays.

### Working on your own plugin

Asking after every save would make this unbearable. The proposal is a switch on
each plugin, **I'm working on this**, that only Mike can turn on:

- An edit by a Full access thread's edit tools loads straight away. That thread
  could already run anything.
- A change from anywhere else (your editor, a shell, a thread with less access)
  shows what changed and takes one click.

It relaxes today's rule that no thread can affect plugins, so it's Mike's call.
It has to be tried against races first (see "Still to prove"). If it can't be
made sound, every change takes the click.

## The directory

A public GitHub repo, `threadbear-plugins`, with one small file per plugin: its
repo, a commit, the digest of its files, and a one-line description. Threadbear
reads the list and downloads from the author's repo.

- **Submitting:** a pull request. `tb plugin submit` writes it, so an agent can
  do it, but sending it is posting in public, so the agent asks first.
- **Checks:** the file is well formed, the commit exists, the digest matches,
  and whoever sent it can push to that repo. Nothing looks at what it does.
- **Listing:** automatic when those pass. If Mike merged each one by hand,
  merging would look like approval.
- **Taking one down:** `withdrawn` stops new installs and tells people who have
  it. `blocked`, for harmful ones, also switches off that digest.
- **Reporting:** a Report link on every entry opens an issue.

Shown at the top of the directory, and again when installing from it:

> **Nobody has checked these plugins.** Anyone can list one. We only check that
> the listing is filled in properly. A plugin can do anything you can do on this
> computer.

No "verified", "official", "trusted", "safe", "featured" or ticks. No install
counts or stars either, as people read those as approval.

## Built in stages

1. **Buttons and one live panel.** The new section, approval for it, repo
   suggestions, and `tb plugin new` and `tb plugin check`. This repo's own
   Worktrees panel moves over. Behind an experiment, off by default.
2. **After-turn checks, worktree setup and I'm working on this.** This repo's
   `checks.ts` goes.
3. **Mike's other patches move**, 18 in 15 projects and his two personal ones.
   An agent can do each. Built-in panels (Convex, Simulator) become ordinary
   built-in features and stop being "patches" underneath.
4. **The directory.**
5. **Patches go.** First a release that says so in What's new, with a prompt
   that has an agent convert a patch. The release after it deletes the code.
   Anyone who hasn't moved sees which files stopped working and that prompt.

Later, with no change to the design: row toggles, app-wide pages (a
contribution with no thread), background checks (a `read` on a timer), and
panels on the phone and website.

## What Mike's patches showed

The council left this open as the thing that could change its answer. Read, not
run, on 22 Dec 2026:

- 14 of the 20 run live code. The other six are only links, pages or checks.
- That code joins, sorts, counts and words things. A data-only format, the
  other design, would need most of a programming language to match it.
- 9 of the 14 keep answers for minutes, so a program started per read is enough.
- None writes files. None uses toggles.
- A short Node program took about 25 ms to start, read a request and answer with
  20 rows on the M5 (30 runs, median), and 83 ms at background priority.

## Where this departs from the council

- **Namespace** `app.mikecann.threadbear`, not `app.threadbear.ui`: a domain
  Mike owns, and room for more than UI.
- **One `read` for rows, badge, summary and showing**, not a call for each.
- **Toggles later**, as nothing of Mike's uses them.
- **Directory listings are automatic.** The council didn't say who merges.

## Still to prove

1. **I'm working on this holds.** From an Ask thread, change a plugin through the
   shell just before and just after a Full access edit. None of it may run. On
   Mac, Linux and Windows. Before stage 2.
2. **Opening a repo runs nothing.** A suggested plugin that would write a marker
   file: no marker, no process. Stage 1.
3. **An old copy is safe with a mixed plugin.** Install one on
   `release/2026-12-01` and record what starts and what it asks. Stage 1.
4. **Script approval covers real worktree setup.** Change
   `runner/scripts/find-node.sh`, which setup runs, and see it wait. Stage 2.
