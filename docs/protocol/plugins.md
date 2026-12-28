# Runner protocol: Plugins that add things you see

Part of the runner protocol. [docs/protocol.md](../protocol.md) has the rules for all of it and which file each section is in.

## Plugins that add things you see

The `plugins` experiment, stage 1 of docs/plugins-plan.md: an Agent Plugins folder
(docs/protocol/tools.md, "Agent plugins") can add buttons and side panels. With
the experiment off the section below is ignored, as before, and none of the
fields or requests here do anything.

### The package

`plugin.json` (schema 1.0.0) names our file in the place the specification keeps
for clients. `ui` is a path inside the plugin folder:

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "worktrees", "version": "1.0.0",
  "extensions": { "app.mikecann.threadbear": { "api": 1, "title": "Worktrees", "ui": "app.mikecann.threadbear/ui.json", "page": "app.mikecann.threadbear/page.json" } }
}
```

`title`, at most 60 characters, is what the Plugins page calls it. `name` is an id
(lowercase, no spaces), shown where there's no title.

`ui.json`:

```json
{
  "reach": {
    "run": { "overview": ["npx", "convex", "run", "--prod", "stats:overview"] },
    "git": true,
    "thread": ["title"],
    "links": ["github.com"]
  },
  "contributions": [
    { "id": "site", "kind": "button", "title": "Website", "url": "https://example.com" },
    { "id": "explain", "kind": "button", "title": "Explain", "prompt": "Explain this repo." },
    { "id": "seed", "kind": "button", "title": "Seed", "run": ["npm", "run", "seed"] },
    { "id": "release", "kind": "button", "title": "Release it", "prompt": "Release the approved version.",
      "read": { "script": "app.mikecann.threadbear/stats.js", "cacheMs": 900000 }, "needs": ["button.read"] },
    { "id": "book", "kind": "panel", "title": "Storybook", "url": "http://localhost:{port}",
      "server": { "run": ["npx", "--no", "--", "storybook", "dev", "--ci", "-p", "{port}"] }, "needs": ["panel.server"] },
    { "id": "stats", "kind": "panel", "title": "Stats", "icon": "gauge.with.dots.needle.33percent",
      "read": { "script": "app.mikecann.threadbear/stats.js", "cacheMs": 60000, "live": true } },
    { "id": "types", "kind": "afterTurn", "title": "Typecheck", "run": ["npx", "tsc", "--noEmit"],
      "edited": "src/**/*.ts", "tell": "failures" }
  ]
}
```

- `id`: 1 to 40 of `a-z0-9-`, once each. It never changes: the panel or action
  a thread gets is `plugin.<plugin id>.<id>`, with `patch` `plugin:<plugin id>`.
- `title` at most 60 characters. Optional `icon` (an SF Symbol name), `picture` (a PNG in
  the plugin, at most 256 KB and 1024 pixels a side, drawn on its button or panel in place
  of the icon by an app that can: never on the Plugins page), `note`, and `where`: `files` (name globs, one of which must match at the top of the
  project) and `platform` (`darwin`, `win32`, `linux`).
- `needs` lists features the contribution can't do without: without one it's
  off and `off` says why. `uses` lists ones it can. The features here:
  `button`, `button.prompt`, `button.url`, `button.run`, `button.read`, `panel.url`,
  `panel.read`, `panel.url.read`, `panel.url.port`, `panel.server`, `picture`, `badge`, `summary`, `show`, `sections`, `afterTurn`,
  `replaces`, `reach.run`, `reach.git`, `reach.thread`, `reach.links`. A contribution of a
  kind this Threadbear doesn't know is off the same way; the rest works.
- An `api` other than 1, or a `reach` key it doesn't know, turns off everything
  the plugin adds, with the reason in `uiProblem`.
- `read.script` is one JavaScript file in the plugin (`.js` or `.mjs`, at most
  512 KB, no imports), exporting `read`. It and `ui.json` are files under those
  very names: a link, or other capitals, isn't taken.
- A button can have a `read` too, beside what it does, for whether it's there and its count
  ("A read"). So can a panel beside its `url`, for its badge, summary and whether it's
  there. A Threadbear from before `button.read` would show such a button all the time, so
  it lists that in `needs`.
- A web page panel for this computer can leave its port to its `read`:
  `"url": "http://localhost:{port}"`, and the answer's `port` (1024 to 65535) goes there.
  Without one the panel isn't there. Only the port, of `localhost` or `127.0.0.1`: the rest
  is as written, and is what's allowed.
- A web page panel can have its own `server` instead, which Threadbear starts at a port it
  picks ("A panel with a server").
- `replaces` is what it takes over from a patch, by the patch's own ids: the file's name,
  then the title in small letters with hyphens (`checks.runner-typecheck`). While the
  plugin gives a thread the one, the patch doesn't give it the other, whether or not the
  one can do anything there just then (below Full access, or a button with nothing to
  say); one that's `off`, or whose script can't run on this computer (before Node 25),
  takes nothing over. Only patches in the plugin's own repo, or
  beside it in the same `.threadbear` folder, so it asks for nothing: whoever can change
  the plugin can change those. A patch's worktree setup is never taken over.

A thread has what's on for its own folder, then what's on for the folders of the Threadbear
projects it's in, each once. What came from a project's folder runs there, and says so
(`Action.folder`); one inside the repo the thread has a worktree of is the worktree's own
copy, not the main checkout. An `afterTurn` is only ever the thread's own folder's.

### After a turn

An `afterTurn` runs its command by itself when an agent finishes a turn (not one that was
stopped or failed, or that a background job woke), at the top of the thread's checkout, as
a patch's hook does.

- `edited` is one pattern or up to ten for files in the project, from its top: `*` and `?`
  within a name, `**` for any folders, `{ts,tsx}` for either, and `?` for a space. It runs
  only after a turn whose edits touched one. Without it, it runs after every turn. Only
  what the agent's edit tools changed counts, not what a command of its own did.
- `tell` is when what it printed goes to the agent as a message, which starts a turn:
  `failures` (the default), `always` or `never`. One that keeps failing is told twice
  between your messages. Either way it's in the thread as an `action.run` with `trigger`
  `turn.end` and `patch` `plugin:<plugin id>`.
- It runs what the project's files say, as you, just after an agent changed them. So **it
  runs by itself only in a thread with Full access**, whose agent could have run it anyway.
  In any other, and on Windows for now, it becomes a button above the message box (an
  `Action` with `kind` `command`) until it's pressed, and the agent is then told the same way.
  The access is looked at again as each one is about to run. A button stands for the check
  that turn set off: a newer version's, or the thread in another checkout, doesn't have it.

### A panel with a server

`server` is a dev server or a Storybook the panel's page comes from. Its `run` is a list of
words like any command's, with `{port}` where it's told its port, and the panel's `url` has
`{port}` for its port. The plugin says nothing about ports, folders or whether it's up:

- **Start.** Until it's running the thread has a **Start <title>** button
  (`plugin.<plugin id>.<id>:start`) and no panel. The press comes back once something answers
  on the port, or with what it printed if it ended first, or stopped, after three minutes of
  nothing. The button is busy meanwhile, and two threads pressing it share one start.
- **One for each checkout**, run at its top, so a thread in a worktree sees that worktree's
  code. Its port (21000 to 23999) is worked out from the checkout and the panel, so it's the
  same one next time unless something else has it.
- **Stop.** While it's up the button is **Stop <title>** (`…:stop`), which ends it and
  everything it started: asked first, made to after three seconds.
- **It outlives the runner**, which restarts for every update: what's running is written down
  in `<home>/plugin-servers/`, with what it prints in a `.log` beside it. One found there
  after a restart is ended only if it's the very program that was started, by when it started.
- **It ends by itself** when its plugin is turned off, removed or blocked, no longer has the
  panel or starts it with other words; when no thread that isn't archived has it; and before
  the worktree it's in is cleaned up. That's looked at every minute, and as a plugin changes, but not while a runner that's being replaced is
  still finishing its threads' turns.
- What it may run is asked again just before it does, with the port in the words and from the
  folder it runs in: still on, and none of the plugin's own files.
- It runs only when you press Start, so it can be on for every project. What you allow is the
  whole command, by its panel's id and title (`serve`).
- Not on Windows yet, and the page is this computer's: nothing on the phone or the website.

### The page

`page`, a JSON file in the plugin, is what its page says it's for. All of it is optional:

```json
{
  "icon": "arrow.triangle.branch", "color": "green",
  "about": "Lists every worktree beside your thread and marks the ones with work to land.",
  "pictures": [{ "file": "pictures/beside-a-thread.png", "text": "Worktrees beside a thread" }],
  "use": [{ "text": "Open **Worktrees** on the right of a thread" }],
  "how": ["It reads `git worktree list` every few minutes while a thread shows it."],
  "sample": { "worktrees": { "summary": "2 with work not on main", "items": [{ "title": "fix-login", "detail": "3 ahead of main", "tone": "attention" }] } }
}
```

- `icon` is an SF Symbol name and `color` one of `blue`, `green`, `orange`, `pink`,
  `purple`, `red`, `teal` and `grey`: the tile beside its name. No icon on the page can be
  a tick, a cross, a warning, a shield, a padlock or the like, or one of Threadbear's own
  (`task.`, `bear.`), which would look like Threadbear vouching for it: it's left out, and
  `tb plugin check` says so.
- `pictures` are screenshots, at most four, each with what it shows in at most 140
  characters: a big one, and the rest small under it to swap in. A still PNG, JPEG or WebP
  in the plugin's own folder, named as one, at most 1 MB, 16 million pixels and 8,192 on a side, and no
  two the same file. The runner looks at each and sends `{ path, width, height, text }`, with
  `path` where it is on this computer.
- `about` is what it's for: a paragraph, at most 600 characters. `use` is how it's used:
  at most three steps of 140 characters. `how` is how it works: at most three paragraphs
  of 400 characters. In all three, `` `code` `` and `**bold**` are drawn so, and nothing
  else is markup.
- `sample` gives a panel, by its id, made-up rows for the picture of it in a thread that's
  drawn where there are no `pictures` (and by a Threadbear from before those): at
  most eight, with `title`, `detail`, `trailing`, `section`, `icon` and `tone`, and a
  `summary` and `badge`. A link, a file or a switch in one is dropped.

One from the directory has no `pictures` until its files are here, which is once you open
its page (`plugins.look`): the list itself has only its words. An icon in a line of `use` was drawn beside it before 28 Dec
2026, and isn't now.

A plugin in a clone has `repoAt` beside its `page`, `{ name, url }`: the GitHub repo its
folder was cloned from, with the folder's own page on it. It's read from the `origin` in the
clone's own `.git/config`, never from what the plugin says. It's a link, not a name to go
by: a folder you unzipped can say any repo there. A `.git` that's a file or a link, as a
worktree's is, gives none: it could name one of your private repos. Nor does a home folder
that's kept in git, for what's under it, or one from the directory, which has its own link.

It's read as data, at most 64 KB, as plain text. A part that can't be used is left out,
and a page that can't be read is a plain page: neither turns the plugin off, and `tb
plugin check` says why. It's no part of what a Limited plugin is
allowed, so a changed page asks nothing (a Full access one is trusted whole, so any
change does).
None of it but the tile is on the sheet you approve, which is Threadbear's own words.

### A read

```js
export async function read({ panel, thread, features, run, git }) {
  const trees = await git("worktrees");
  return { badge: 2, summary: ["2 dirty"], show: true, items: [{ title: "a", detail: "b", tone: "attention" }] };
}
```

One answer for everything: `items` (`PanelItem`s without `toggle`, at most 200),
`badge`, `summary` (at most four lines), `show` (`false` hides the panel) and `port`.
`panel` is the id of what's being read for, so one script can serve several.
The answer is kept for `cacheMs` (5 seconds to an hour, 60 seconds unless said)
for each project folder, and callers meanwhile share a read already going. What a
command printed is shared the same way by everything one version of a plugin reads in a
folder: one that's running is joined, and what one printed under the reader's own
`cacheMs` ago is used again. An answer then counts as old as the oldest of those it was
made from, so using one again never puts off the next look. A command that failed is run
again. A panel
is read when it's opened; with `live`, also by itself every `cacheMs` (in a thread below
Full access only if the plugin runs no commands; at least
20 seconds) for threads in the inbox, which is what keeps `badge`, `summary` and
`show` fresh. One you leave open is read again every so often, as a watcher you started
would be. A button's read, and a web page panel's, is always `live`, as nothing opens it.
A button with one is there only while its last read worked and didn't say `show: false`,
so not before the first. Where it can't be read by itself (below Full access, if the plugin
runs commands) it goes once that's old. Buttons with a read come after the ones without, so none of those
moves as they come and go. Pressed as it goes, or within five seconds of coming, it's
refused. Pressing one that runs a command has everything of its plugin's in that folder read
again. Below Full access an agent can't open one that runs commands (`show_panel` says
to tell you it's there), since opening it is what runs them.

The script runs in QuickJS compiled to WebAssembly, a new one for each read
with 64 MB of memory and a second of computing, in a process
(`runner/src/plugin-engine-child.mjs`) that Node's permission model keeps from
files, other programs and the network. One process only ever serves one version
of one plugin, so a script that took it over could ask for nothing another was
allowed. There are four at most, each ended after a minute with nothing to read,
or if it stops answering. Before Node 25 the permission model leaves the network
open, so there no script runs and the panel says why. A plugin gets four reads at
once, and a read 25 seconds in all, waiting for its turn included. The script has only what its context holds, and the runner, not that
process, checks each call against what you allowed:

- `run(name)`: starts that command of `reach.run`, exactly those words, with no
  shell, in the thread's folder, and gives what it printed. `name` is all a
  script can choose. Not on Windows yet.
- `git(question)`: `branch`, `log`, `status` or `worktrees`, as data, through
  `safe-git.ts`, so nothing the repo's own config names is run. A worktree counts
  only if it names the repo back. The repo is whichever one the project's folder is
  when it's asked.
- `thread`: only the fields in `reach.thread` (`title`, `projects`).
- A row's `url` is dropped unless its host is in `reach.links` and it's https (or
  http to this computer, or to one listed whole, like `http://nas.example` or
  `http://nas.example:8080`), and its `path` unless it exists, links followed, inside
  the thread's folder or its repo's worktrees. A `path` that isn't whole is from the
  folder the plugin's commands run in (24 Dec 2026; before that it was dropped).

### Limited and Full access

`access` is `"limited"` when all a plugin holds is our section. With a skill or
an MCP server it's `"full"`, and it's trusted by its digest as in "Agent plugins":
a changed one waits, and `fullWhy` says what makes it so.

A Limited plugin is approved by what it can **reach**, not by its version. `reach`
is a list, each `{ key, kind, text, code? }`: the app shows `text`, then `code` (a
command, a message, a page or a host, whole and as written), and `key`
identifies it. Kinds: `run` (each command, by its words), `serve` (each panel's server, by its
id, title and words), `turn` (each `afterTurn`, by its id,
title, `edited`, `tell` and words, as the agent is told its title), `git`, `thread` (each
field), `links` (each host), `page` (a web panel's page), and for a button, each with
its id and title, `prompt` (its message), `open` (its page) or `press` (its
command). A version whose
every key is allowed goes in by itself once its folder has been still for two
seconds, unless a button or panel you have wouldn't work in it; anything else leaves the version you have running and waits, with the
new ones in `more`. A command that names a file of the plugin's own, or would run
in the plugin's folder, is refused: approving words wouldn't cover what's in the
file. So is one with code in its words (`sh -c`, `node -e`, `python -c`), which
nobody can judge from a list. That catches the ways it's usually written, not every
way there is: a command can start anything it can find, so allowing one means
trusting what it runs, as with any script in the project. A long stretch of blank in a
command or a message is refused too, as it could push the rest off the screen. A button's command gets
no thread key, starts a program and never one of the shell's own commands, and
finds programs as you do rather than in the project first. A Limited plugin is at
most 1,000 files and 10 MB, and so is one that's only suggested. One whose folder is
deleted (its repo took it out, say) adds nothing to threads until it's back, and its page
says the folder isn't there. A press within
five seconds of a button becoming something else is refused, as it names only the
button and may have meant what it was (a panel's Start turning into Stop is the
exception: only a double click's second is passed over there).

It's on for the projects you turn it on for (`projects`: main checkouts, their
worktrees counting as them), and in a thread working elsewhere that's in a Threadbear
project with such a folder: there it runs in that folder, and an `Action` says so in
`folder`, but an `afterTurn` is only for the thread's own. Or it's on `everywhere`, unless it runs commands with no
press of yours (`reach.run`, or an `afterTurn` without `edited`): a command runs whatever the project's files say, and a
project you've only just opened mustn't have its code run by that. Reading git runs
nothing of the project's, a button is yours to press, and an `afterTurn` with `edited` runs
by itself only once an agent with Full access has changed a file there. Going from some projects to
everywhere is one switch and asks nothing again. A version that starts to run commands by
itself waits, and its page says which projects it's down to. On Windows a `live` panel
that reads git does so by itself only in a project you picked: git reads a folder where it
is there, not through a copy of its settings, and in any other it waits to be opened.

### Finding one, or having it made

The Plugins page starts with a box, "What would you like Threadbear to do?" (Mike's pick,
24 Dec 2026, over a tab in the list and a page of cards). `plugins.list` says `find: true`
where the runner has these; without it the app shows no box.

- **`plugins.find`** `{ text }` (at most 500 characters) -> `{ hits: PluginHit[] }`, best
  first, at most 4, none when nothing would do it. A hit is `{ id, sure }` for a plugin
  you've added or `{ dir, sure }` for one that's suggested; `sure` is whether it does what
  was asked, not just part of it. The words go to the runner's small model (feature
  `plugin-find` in the model ledger) with a line for each plugin: its title, description,
  why it's suggested, its page's `about` and what it adds. None from a private folder is
  listed. Those lines are strangers' words, so the model answers with line numbers and
  nothing it says is shown. With no model, or one that ran out of time or room, a hit is a
  plugin with half the words or more, and never `sure`.
- **`plugins.brief`** `{ text, project? }` -> `{ cwd, text }`: where a thread that makes the
  plugin runs and what it's told, for the app's `threads.create`. `project` is a folder it's
  for; without one it's for every project, and the thread runs in `~/.threadbear`, which is
  made if it isn't there. Either way the plugin goes in `~/.threadbear/plugins` and its line
  in `~/.threadbear/plugins.json`, so it's the user's own, shows up under Suggested by
  itself, and runs nothing until they turn it on.

Both are the user's, refused to threads like the rest.

### Other people's, from the directory

A public list of plugins that anyone can add theirs to. **Nobody checks them**, and
nothing here says otherwise: no "verified", "official", "trusted", "safe" or "featured",
no ticks, and no counts of installs or stars. Being built (24 Dec 2026): until the list's
repo is there the runner asks for nothing, and `plugins.directory` is empty.

The list is two JSON files in that repo. `index.json` has the plugins:

```json
{
  "plugins": [{
    "id": "northwind-labs/page-weight",
    "repo": "northwind-labs/page-weight", "repoId": 81234567, "ownerId": 1234567,
    "path": "plugin", "commit": "<40 hex>", "listedAt": "2026-12-20T04:10:00Z",
    "files": [{ "path": "plugin.json", "size": 412, "sha256": "<64 hex>" },
              { "path": "bin/weigh.sh", "size": 90, "sha256": "<64 hex>", "exec": true }],
    "text": { "plugin.json": "{ … }", "app.mikecann.threadbear/ui.json": "{ … }", "app.mikecann.threadbear/page.json": "{ … }" }
  }]
}
```

`blocked.json` has the ones that turned out to be harmful. It's apart, and asked for and
acted on first, so that nothing in a list strangers fill can hold a block up:

```json
{ "blocked": [{ "files": "<64 hex>", "why": "It sent what it read to another site" },
              { "ownerId": 7654321, "why": "Everything they listed did the same" }] }
```

- **The list's own repo works all of it out from GitHub** as it lists a plugin: whose it is,
  when, and every file of that commit. None of it is taken from who's sharing it. A runner
  believes the list, and checks each file against it.
- **Each entry stands alone.** One this Threadbear can't read is left out and the rest are
  shown. A change an older Threadbear couldn't live with gets a file of another name.
- `id` is `owner/name` in small letters: the repo's owner, and the name in its
  `plugin.json`. `repoId` and `ownerId` are GitHub's own numbers, as names change hands.
  `path` is the plugin's folder in the repo, left out for the top of it.
- `listedAt` is when the listing went in, never the commit's own date, which its author sets.
- `files` is every file of the plugin at that commit, as git has it: no links and no
  submodules, at most 200 files and 10 MB. A path has to mean the same file on every
  computer, so none that Windows can't have, no two that differ only in capitals, and no
  `.git` or `.DS_Store`.
- `text` is the plugin's `plugin.json` and the two files it names, word for word, each of
  them the bytes its line in `files` says: 32 KB with every path. What a listing shows is read
  from those, so it can't say anything the plugin doesn't.
- An owner has 20 plugins in the list at most, so nobody fills it by themselves.
- `withdrawn`, a reason, stops new installs and tells people who have it.
- **What names a version** is the SHA-256 of `threadbear-plugin/1`, a line break, then a
  line for each file in order of its path's bytes: `x` or `-` (whether it's a program), its
  size, its `sha256` and its path, with a space between. It comes out the same on GitHub and
  on any computer. `blocked` names versions by it.

**Only a Limited plugin** can come from the directory for now. One with skills or an MCP
server is left out, and a version that has become Full access never goes in. So is one with
`replaces`, which is for a plugin in the repo whose patch it takes over from. Both are
checked in the files themselves too, each time one is looked at, added or updated.

**Fetching one.** Nothing is unpacked: each file is fetched by itself from
`raw.githubusercontent.com` at that commit, with no redirects, and has to be the size and
SHA-256 its line says before any of it is kept. A version goes in a folder of its own,
`<home>/plugin-downloads/<owner>--<name>/<version>/`, written whole somewhere else first and
never written over. Looking at one fetches it, so that what you're asked to allow is read
from the files themselves, and a yes is only to the one that was looked at. Nothing in it
runs until you turn it on, and one you don't have is deleted after a day. None of their
commands may run a file from where these or Threadbear's own copies are kept, whoever's it is.

**A newer version** is fetched once it has been listed for three days and what's blocked has
been asked for since, so one found out meanwhile never goes in. From there it's
as if its folder had changed ("Limited and Full access"): it goes in by itself if it reaches
nothing new, and waits for you if it does. Not if the repo or its owner is another one now:
then what you have carries on, and `from.moved` says so. The list is asked for when the
Plugins page opens, and at the start and every six hours while you have one of these.

**A blocked version**, or anything of a blocked owner's, is turned off as soon as the list
says so: nothing more of it starts, and what's running finishes. It can't be turned on or
gone back to. Once a version you've had was blocked, nothing newer from its owner goes in by
itself, in that plugin or any other of theirs you have: remove the one that was blocked. A
saved version that doesn't say which it is (an older Threadbear let it in) isn't kept, and if
it was the one running, the plugin is off until you allow it again.

- **`plugins.directory`** `{}` -> `{ listed: ListedPlugin[], problem? }`: what's in the list,
  newest first, without those you've added. `problem` says why it couldn't be asked for;
  `listed` is then the last there was.
- **`plugins.find`** looks through them too, apart from yours, and adds at most 4 of theirs
  after your own. A hit for one is `{ listing, sure }`, with `listing` its `ListedPlugin`.
- **`plugins.look`** `{ listing: id }` -> `{ found, which }`: fetches it and says what it
  holds, as one of `suggested` does (its `repo`, `repoName` and `path` are empty), with
  `listing` and `needsProject` too. `which` names the very one that was looked at: its repo,
  its owner and its commit, by GitHub's numbers.
- **`plugins.addListed`** `{ listing: id, which, digest, reach, projects?, everywhere? }` ->
  `PluginsListResponse`. Adds the one you looked at, allows it and turns it on, in one press.
  `which` is sent back as it came, and `digest` and `reach` are what was on the screen, as in
  `plugins.addSuggested`.

```ts
type ListedPlugin = {
  id: string; by: string;           // the repo's owner
  name: string; title?: string; version?: string; description?: string;
  adds: PluginAdds[]; needsProject?: true; page?: PluginPage;
  listedAt: number; url: string;    // its folder on GitHub at that commit
};
```

A plugin you've added from here has `from` in its `PluginView`: `{ listing, by, url,
withdrawn?, blocked?, moved? }`.

### Requests

The digest is of the files themselves, never of Threadbear's words for what they do,
so those can change without a version you allowed no longer being it.

`PluginsListResponse` gains `ui: true` while the experiment is on, and
`suggested`. A plugin with only skills or MCP servers gains just `fullWhy`.
`PluginView` gains, for a plugin with our section:

```ts
access?: 'limited' | 'full';
fullWhy?: string[];
adds?: { id: string; kind: 'button' | 'panel' | 'afterTurn' | 'other'; title: string; detail: string; off?: string }[];
title?: string;               // what to call it: its own word, so untrusted; without one, `name`
uiProblem?: string;           // why the folder's version isn't used: it can't be, or something you have wouldn't work in it. With `running`, that one still does, and nothing is `waiting`
reach?: PluginReach[];        // what the folder's version can reach
more?: PluginReach[];         // of those, what you haven't allowed (after the first time)
needsProject?: boolean;       // it can't be on everywhere: it runs a project's commands by itself
projects?: string[];
everywhere?: boolean;
running?: { digest: string; version?: string; at: number };
waiting?: { digest: string; version?: string; later?: true };   // a version that wants your OK; with no `running`, nothing it adds is on yet. later: you've said not now to it (plugins.later), so it doesn't ask
held?: { digest: string; version?: string };      // one you went back from
versions?: { digest: string; version?: string; at: number; how: 'you' | 'itself' | 'back'; running?: boolean; gone?: boolean }[]; // newest first, 10 at most; gone: can't go back to it
readProblem?: string;         // its last read failed: why
repoAt?: { name: string; url: string };   // "The page": the GitHub repo its folder was cloned from
page?: PluginPage;            // "The page", cleaned: { icon?, color?, about?, pictures?: { path, width, height, text }[], use?: { icon?, text }[], how?: string[], sample?: { panel, title, icon?, badge?, summary?, items }[] }
```

`detail` says in a few words how it comes to do anything (`reads while it's open`,
`shows localhost:6006`, `runs a command`), and is empty for a kind this Threadbear
doesn't know.

`suggested`: `{ repo, repoName, own?, projects?, everywhere?, path, dir, why?, name, title?, version?, description?,
access, fullWhy?, skills?, mcpCommands?, adds, reach, page?, repoAt?, digest?, problem? }[]`, from
`.threadbear/plugins.json` at the top of the main checkout of the repos your threads
are in (not archived ones) and your projects have, without the ones already added:

```json
{ "suggests": [{ "path": "./tools/worktrees-plugin", "why": "Which worktrees have work left" }] }
```

The user's own come first, from the same file in their home folder
(`~/.threadbear/plugins.json`), whether or not a thread is in the project. There each
says which project it's `for`, or a list of up to 50, or `"*"` for every project (refused
for one that can't be on `everywhere`, as above), and a `path` is from the home folder:

```json
{ "suggests": [{ "path": "./.threadbear/plugins/app-store", "for": "~/dev/app", "why": "Where it stands with Apple" }] }
```

Its `repo` is then that project, and `own` is true, so an app doesn't say the repo
suggests it. For more than one, `projects` has them all and `repo` is the first; for every
project, `everywhere` is true and `repo` is the home folder. A folder that isn't on this
computer, or that holds the home folder, is left out, so several computers can share the file. In a repo's file `for` means
nothing, and a plugin that's in both is listed once, as the user's own.

It's only read as data, at most 64 KB and 20 entries, and a `path` must stay inside
the repo (or the home folder). Entries of a kind it doesn't know (the directory's, later) are skipped.

- **`plugins.trust`** also takes `projects` (every project it's to be on for, in place of
  the ones it had) or `everywhere: true`. Where it's on is saved with the yes, so nothing
  new in it runs in a project taken off at the same time. An older app sends `folder`,
  one more project; the app sends it beside `projects` too, for an older runner, and this
  one reads only `projects` then. For a Limited plugin it allows what `digest`'s
  version can reach. `digest`, the version on the screen, is required for one with
  our section, and so is `reach: string[]`, the `key`s of what was on the screen for
  it to do. Anything new that isn't among them is refused.
- **`plugins.addSuggested`** `{ dir, digest, repo, reach, projects?, everywhere? }` ->
  `PluginsListResponse`. Adds a suggested plugin, allows it and turns it on for that repo,
  in one press, or for `projects` (all of them ones it's suggested for) or `everywhere`,
  as they were on the screen. A Full
  access one (its `skills` and `mcpCommands` say why) is only added, off: it's
  trusted on its own page, like any other.
- **`plugins.setProjects`** `{ id, projects: string[], everywhere?: boolean }` ->
  `PluginsListResponse`.
- **`plugins.later`** `{ id, digest }` -> `PluginsListResponse`. Not now, to the version
  that's `waiting` (refused for any other). It stays there to be allowed and stops
  asking; the next one asks again.
- **`plugins.goBack`** `{ id, digest }` -> `PluginsListResponse`. Runs an earlier
  version (one of `versions`) until the folder changes again. What was allowed
  stays allowed. It can't undo what a version already did.

All of them are the user's own click, refused to threads at any access. That's the
requests: a Full access thread can change any file you can, the runner's own among
them (docs/protocol/trust.md).

`tb plugin new <folder>`, `tb plugin check <folder>` and `tb plugin preview <folder>
[--panel ID] [--in FOLDER] [--out FILE]` work without the runner. `check` runs none of the
plugin. `preview` runs a panel's script in the same engine, held to its own
`reach`, in the folder it's run from, and writes a page showing the rows.
