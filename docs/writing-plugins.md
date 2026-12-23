# Writing a plugin

How to make a Threadbear plugin that adds buttons above the message box, panels beside a
thread, or a check that runs after an agent's turn. Written for agents as much as people. Every field is in
[protocol/plugins.md](protocol/plugins.md); this is how to get one working. It needs the
**Plugins** experiment (Settings > Advanced > Experiments).

## Start one

```sh
tb plugin new .threadbear/plugins/build-times   # a working example, in the repo it's for
tb plugin check .threadbear/plugins/build-times    # what it adds, what it can reach, what's wrong. Runs nothing
tb plugin preview .threadbear/plugins/build-times  # runs the panel's script here and draws its rows on a page
```

`preview` prints the rows, the page's path and anything the script passed to `console.log`.
Look at the page before you call it done.

## Where to put it

- **For one repo:** in the repo, at `.threadbear/plugins/<name>/`, with a line in
  `.threadbear/plugins.json` so it's suggested to anyone who opens the repo:

  ```json
  { "suggests": [{ "path": "./.threadbear/plugins/build-times", "why": "How long each build took" }] }
  ```

  Threadbear reads the main checkout's copy. Written in a worktree, it shows up once it lands
  on main, so use `preview` until then.
- **For everywhere, or just you:** any folder of its own, added with **Add a folder**.

One yes can cover every project, unless it runs commands by itself (`reach.run`, or an
`afterTurn`): then it's turned on a project at a time. So read git with `git` rather than a
command, and give it `where` if it only makes sense in some projects (`{ "files": [".git"] }`).

Nothing runs until the user turns it on, on the **Plugins** page. You can't do that for them:
tell them it's there, what it adds and what it can reach.

## A panel's script

```json
{
  "reach": { "git": true, "run": { "times": ["node", "scripts/build-times.mjs", "--json"] } },
  "contributions": [
    { "id": "times", "kind": "panel", "title": "Build times", "icon": "clock",
      "read": { "script": "app.mikecann.threadbear/times.js", "cacheMs": 60000 } }
  ]
}
```

```js
export async function read({ run }) {
  const builds = JSON.parse(await run("times"));
  const slow = builds.filter((b) => b.seconds > 300);
  return {
    badge: slow.length,
    summary: slow.length ? `${slow.length} over five minutes` : "All quick",
    items: builds.map((b) => ({ title: b.name, trailing: `${b.seconds}s`, tone: b.seconds > 300 ? "warning" : "done" })),
  };
}
```

- The script is one `.js` file with no imports, files, network or timers. It has `run(name)`,
  `git("branch" | "log" | "status" | "worktrees")` and the `thread` fields it asked for.
- A command is a list of words, run as they are with no shell: no pipes, `$VARS` or `~`. Put
  anything longer in a script in the repo and run that. `sh -c`, `node -e` and the like are
  refused: the user can't judge code in a list of commands.
- A command can't run a file in the plugin's own folder yet. The user approves the command's
  words, and those don't say what's in the file.
- A row has `title` and any of `detail`, `trailing`, `section`, `icon`, `url`, `path` and
  `tone` (`attention`, `working`, `done`, `failed`, `warning`).
- `"live": true` keeps the badge and summary fresh while the panel is closed, for every
  thread in the inbox. Leave it out unless the badge matters.
- A read gets 25 seconds in all, and each command 20.
- Scripts run only where the runner is on Node 25 or newer. Elsewhere the panel says so.

## A check after each turn

```json
{ "id": "types", "kind": "afterTurn", "title": "Typecheck",
  "run": ["npx", "tsc", "--noEmit"], "edited": "src/**/*.{ts,tsx}" }
```

- It runs at the top of the project once a turn has changed a file `edited` matches, and the
  agent gets what it printed if it fails. `"tell": "always"` tells it either way, `"never"`
  only leaves the result in the thread.
- Make it quick, and quiet when all is well: it runs after every matching turn.
- The same rules as any command: a list of words, no shell, no file of the plugin's own.
- In a thread without Full access it waits as a button instead of running by itself.

## Ask for as little as you can

`reach` and every button's command, message and page are what the user reads before turning
it on. A new version that reaches nothing new goes in by itself. One that wants more waits
for them. So:

- Name the narrowest command that does the job, and prefer `git` to running git yourself.
- Don't add skills or an MCP server to a plugin that's only a panel: that makes it Full
  access, and then every change waits. Make two plugins.
- Give things ids you'll never change. The plugin's `name` is one too; the `title` beside
  `api` in `plugin.json` is what people see, so make it a proper name ("Build times").

## Give it a good page

The user decides from its page, so write that too. `tb plugin new` makes one to fill in, the
`page` file named beside `ui` in `plugin.json`, and `check` says what's missing.

- `description` in `plugin.json` is the line under its name: what they get, not how it works
  ("See which worktrees still have work that isn't on main").
- `about` is a short paragraph on when it helps. `use` is up to three lines on using it,
  starting with where to find it ("Open Worktrees on the right of a thread"), each with an
  `icon`. Not a tick, a cross or a warning: those are Threadbear's to give.
- `sample` is made-up rows for the picture of it in a thread. Make them look real, but never
  copy real ones: names, numbers and paths there are public if the repo is.
- `icon` and `color` are its tile. Pick a symbol for what it's about. One this app doesn't
  have is drawn as a box.
- Leave out what it's allowed to do and how it updates. Threadbear says that itself.

## Old and new Threadbears

- `"api": 1` is the contract this is written to. New things are added to it, never changed.
- `needs` on any of them lists what it can't work without (`["badge"]`). A Threadbear
  that lacks one turns off that part and says why. Without `needs`, unknown extras are
  ignored.
- In a script, look in `features` before using something newer.

## Not yet

Worktree setup and switches on rows are still patches
([protocol/patches.md](protocol/patches.md)), and so is a panel that has to run its own files.
[plugins-plan.md](plugins-plan.md) says when each comes over.
