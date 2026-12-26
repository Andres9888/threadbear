# Installing Threadbear (for an agent)

You're an agent (Claude Code, Codex or similar) installing Threadbear on the
computer you're running on, for the person you're working with. It can be a
Mac, or a Windows or Linux PC with no Mac anywhere. Follow these steps in
order; they're written for a Mac, and "On Windows" and "On Linux" say what's
different there. Stop and ask them at the points marked **Ask**; everything else you
can do yourself. `README.md` says what Threadbear is.

Before setup, tell them the runner starts at login and keeps working
after they quit the app. It can start update threads on their Claude or Codex
login. Show them how to stop it and uninstall:
[on a Mac](docs/uninstall-mac.md), or "Taking it off again" below on Windows
and Linux.

## 1. Check the computer

### On a Mac

Run these and fix what's missing before going on:

- `sw_vers -productVersion` and `uname -m`: macOS on `arm64` (Apple silicon).
- `xcode-select -p`: Xcode's command line tools. If it fails, run
  `xcode-select --install` and **Ask** them to click Install in the window
  it opens, then carry on. Full Xcode isn't needed, and the app's build
  fetches the exact Rust it needs itself (no rustup).
- `node -v`: 24 or newer. If not, install it with nvm
  (`nvm install 24 && nvm use 24`) or Homebrew (`brew install node@24`), and
  use that `node` for the rest.
- Claude Code (`~/.local/bin/claude` or `claude` on the PATH) or Codex
  (`codex`): one of them installed and logged in. You're probably running in
  one of them already.
- `launchctl print gui/$(id -u) >/dev/null && echo yes`: says `yes` when
  someone is logged in to the desktop. The runner only starts for a desktop
  login, so if it says nothing, **Ask** them to log in to the Mac's desktop.

### On Windows

Windows 10 or 11, as the person who'll use it, in PowerShell. Setup itself
needs no admin rights. It's native, with no WSL, and newer than the
Mac, so expect rough edges: a project's patches run only when clicked, its
hooks don't run, a new worktree's setup is run by the thread's agent, and the
Mac-only tools are off.

- **Git for Windows** (`winget install Git.Git`). Its bash runs patch buttons
  and checks, and Claude Code uses it too. Git on its own isn't enough.
- **Node 24 or newer** (`winget install OpenJS.NodeJS`), or the zip from
  nodejs.org unpacked somewhere of theirs.
- **Claude Code** (`irm https://claude.ai/install.ps1 | iex`, then
  `claude auth login`) or Codex, logged in.
- **For the desktop app:** GitHub's CLI (`winget install GitHub.cli`), a
  current one. Setup downloads the ready-made app from Mike's releases and uses it to
  check the file really came from there. It doesn't need a GitHub login for that.

  Only a copy with its own changes to the app, or a PC with an ARM chip, has to
  build it instead. That takes Rust (`winget install Rustlang.Rustup`) and
  Visual Studio's C++ build tools:

  ```powershell
  winget install Microsoft.VisualStudio.2022.BuildTools --override "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
  ```

  **Ask** them first: it's several GB, and Windows asks for an admin yes. Setup
  works without any of this too: it installs everything but the app, and says
  what to install.

  The app isn't signed with a certificate. Windows 11's Smart App Control stops
  such apps when it's on, and setup says if it is.

Open a new terminal afterwards, so it sees what was installed.

### On Linux

Ubuntu 24.04 on x86_64 is what's been tried. As an ordinary user with sudo,
not root, and logged in as that user rather than through `su` (the runner is
a systemd user service).

- `sudo apt-get install -y git python3 imagemagick librsvg2-bin bubblewrap jq
  lsof rsync` (for pictures, Codex's sandbox and the installation's checks)
- **Node 24 or newer**, from nvm (`nvm install 24`) or nodejs.org.
- **Claude Code** (`curl -fsSL https://claude.ai/install.sh | bash`, then
  `claude auth login`) or Codex (`npm i -g @openai/codex`, then
  `codex login --device-auth`), logged in.
- **For the desktop app:** GitHub's CLI, a current one
  ([its own packages](https://github.com/cli/cli/blob/trunk/docs/install_linux.md),
  as Ubuntu's can be older), to check the ready-made app setup downloads, and
  the app's libraries: `sudo apt-get install -y libasound2-dev
  libfontconfig-dev libwayland-dev libx11-xcb-dev libxkbcommon-x11-dev
  libzstd-dev libvulkan-dev mesa-vulkan-drivers`. A copy with its own changes to
  the app builds it instead, which also takes rustup (https://rustup.rs),
  `build-essential` and `pkg-config`. A server with no screen needs none of
  this: setup leaves the app out there.

## 2. Get the code

If you aren't in a copy of the repo already, fork it rather than cloning
it, so their changes have a home of their own and Mike's updates can still
come in:

```sh
cd ~ && gh repo fork mikecann/threadbear --clone
```

If `gh` isn't logged in (`gh auth status` fails, which an expired login
does too), run `gh auth login --web` and **Ask** them to approve it in the
browser. If they'd rather not use GitHub, a plain
`git clone https://github.com/mikecann/threadbear ~/threadbear` works too:
setup then makes Mike's repo their `upstream`, and they can fork later.
Work from `~/threadbear` from here on. In PowerShell, run the two halves as
two lines (Windows' own has no `&&`); the folder is `$HOME\threadbear`.

## 3. Run setup

Look first, without changing anything:

```sh
./threadbear setup --dry-run --yes
```

On Windows the command is `node scripts\setup.mjs` wherever these docs say
`./threadbear setup`, with the same options:

```powershell
node scripts\setup.mjs --dry-run --yes
```

**Ask** them, in one message:

- whether this computer is joining a Threadbear they already have on another machine
  (then: the name of that Convex project),
- otherwise, what to call their new Convex project (default `threadbear`),
- and if the dry run said their Convex login has several teams, which team
  it goes in (pass it as `--team <slug>`).

Then run it, with their answers:

```sh
./threadbear setup --yes --project <name>
# joining an existing project instead:
./threadbear setup --yes --existing --project <name>
```

**Only if they ask to self-host** (keep their threads off Convex cloud; not on
Windows yet, where setup stops and says so):
say first that we recommend Convex cloud, and that self-hosting means no
phone notifications, the phone needing Tailscale on, nothing working while
this Mac sleeps, and share links only opening on their tailnet
(docs/self-hosting.md). If they still want it, check `docker info` works
(**Ask** them to install and start Docker Desktop or OrbStack if not) and
that `tailscale status` shows this Mac logged in (**Ask** them to install
and log in to Tailscale if not), to a tailnet of their own: setup puts the
backend on whichever tailnet that is, so **Ask** if it looks like their
work's. Then, in place of the commands above:

```sh
./threadbear setup --self-hosted --dry-run --yes
./threadbear setup --self-hosted --yes
```

No Convex login or team is needed. If it stops asking for HTTPS
certificates or MagicDNS, **Ask** them to turn those on in the Tailscale
admin console (DNS), then run it again.

**If they won't use the phone, or can't use Tailscale** (their work keeps
them on its own tailnet, and Tailscale only has one on at a time), add
`--local`: the same backend on this Mac's 127.0.0.1 only, with no
Tailscale at all. Say what that leaves out first: no iPhone app at all, no
second Mac, and the website and share links only open on this Mac. Don't
pick it for them because Tailscale is missing; ask which they want. Check
`docker info` as above, then:

```sh
./threadbear setup --self-hosted --local --dry-run --yes
./threadbear setup --self-hosted --local --yes
```

Running setup again later keeps it local. To move it onto a tailnet once
they have Tailscale, `./threadbear setup --self-hosted --tailnet`; their
threads stay.

**If their phone already reaches this Mac their own way** (a reverse
proxy such as Caddy or nginx, cloudflared, their own Tailscale or VPN),
`--url` and `--site-url` take the two https addresses their proxy answers
on, pointed at `127.0.0.1:13210` and `127.0.0.1:13211`, and setup leaves
Tailscale alone. **Ask** them for both addresses; don't make them up or set
up their proxy for them unless they ask. Check `docker info` as above, then:

```sh
./threadbear setup --self-hosted --url https://<their api address> --site-url https://<their site address> --dry-run --yes
./threadbear setup --self-hosted --url https://<their api address> --site-url https://<their site address> --yes
```

If it stops because an address doesn't reach the backend, it says which
one and from where (this Mac or inside Docker): pass that on, as it's
their proxy or DNS to fix.

If your own permission check refuses to run setup (Claude Code's auto mode
does: it's a script you've just downloaded), that's its job, so don't try to
get round it. **Ask** them to allow it, by running the command themselves
with `! ` in front or by adding a permission rule for `./threadbear setup`,
then carry on from what it printed.

New threads start in `~/ThreadbearThreads`, which setup makes (not
`~/Threadbear`: macOS ignores case, so that would be this repo's folder).
They can change it in the app's Settings, and pick a folder for each
thread as they start it.

On Windows and Linux, `--no-app` leaves the desktop app out. If setup finishes
with "apart from the desktop app", install what step 8 listed, open a new
terminal and run the same command again. The app is in the Start menu or the
apps menu afterwards. **It doesn't update itself there yet**: the runner does,
and `./threadbear setup --app-only` (`node scripts\setup.mjs --app-only`) gets
the newest app. The rest of this section is
about a Mac.

The first run takes 30 to 45 minutes, most of it building the Mac app
(fetching the exact Rust the repo pins the first time), and needs about 5 GB free.
Tell them, so they can leave it running. Along the way:

- If they aren't logged in to Convex, it opens a Convex page in the browser
  and waits. **Ask** them to approve it (and to make a free account if they
  haven't got one).
- If their Convex login has several teams, it stops and lists them. **Ask**
  which one, and run it again with `--team <slug>`.
- Any other stop says what's wrong; fix it and run the same command again. It
  carries on from where it got to.

It opens the app once it's built (`~/Applications/Threadbear.app`) and
finishes with "Threadbear is set up." The app starts with a few setup cards:
their agents, where threads start, the phone, and a few things worth turning
on. **Ask** them to go through them.

Setup also puts `Threadbear Runner.app` in `~/Applications`. It's the small
program that runs the runner in the background; it isn't for opening. When
an agent in a thread first reads a protected folder (Desktop, Documents,
Downloads, iCloud or Dropbox), macOS asks whether to let "Threadbear Runner"
do that. Tell them that prompt is Threadbear's, so they can answer it.

## 4. The phone and the browser

Both happen in the app, in Settings (⌘,) › Phone & browser. **Ask** them to
open it there:

- "Show the code" shows a QR code to scan with the Threadbear iPhone or
  Android app. The Android one isn't on Google Play yet: docs/guide.md, "On
  Android", says how to install it from GitHub.
- "Open signed in" opens their Threadbear website in their browser, signed in.
- The same tab lists what's paired, each with Revoke.

The terminal scripts still work when there's no app window to hand
(`npm run web:sign-in`, and `swift ios/scripts/pair-qr.swift --prod --url
<the URL setup printed>`), but never show or print a pairing link or token
yourself: it can run their agents.

## 5. Tell them it's done

Say what was set up (their Convex project and its URL, where the app is), and
that the runner and app update themselves when their `main` changes (on
Windows and Linux only the runner: `setup --app-only` gets the newest app). Also say,
in a line, that full sync is off: it would let their phone, the website and other
machines show tool output and diffs too, and `tb settings full on` turns it on.

## Another Mac (optional)

Running Threadbear on several machines is supported, for example a laptop and a
Mac mini that's always on. Each runs its own threads in its own folders, and
project files aren't copied between them. To add a Mac, follow this file on it
and say yes to joining (`setup --existing`), then on the first Mac run
`tb runner add <name> --ssh <user>@<that Mac>.local` and `tb restart` on the new
one; setup prints the exact command at the end. The new Mac needs Remote Login
on (System Settings > General > Sharing > Remote Login; setup says if it's off),
and the first Mac has to reach it by ssh without a password or a question, as
`tb runner add` can't answer either: run `ssh -o ForwardAgent=no -o
ClearAllForwardings=yes -o ForwardX11=no <user>@<that Mac>.local` once by hand and say yes to its host key only if the
fingerprint matches the new Mac's own (`ssh-keygen -lf
/etc/ssh/ssh_host_ed25519_key.pub` there), and run `ssh-copy-id -o
ClearAllForwardings=yes <user>@<that Mac>.local` if it asks for a password.
Setup prints both with the right names filled in. (With no
ssh between them, `--out <file> --id <runnerId>` writes the key to a file, which
goes in the new Mac's `secrets/convex-key`.) Only the first Mac's app lists every
machine's threads, so that's best as the Mac they sit at; the phone and website
show them all. The guide's "If you run Threadbear on more than one Mac" has the
rest, and `docs/setup-and-updates.md`, "A Mac nobody sits at", covers one left on
its own.

## 6. A Linux server as well (optional)

Once Threadbear works on one computer, a Linux server can be a second,
always-on runner: its threads show in the app's sidebar and on the phone, and
the composer's machine chip starts threads there. Threads on it are opened and
steered through Convex, so nothing connects to it directly. A Hetzner cloud
server with 8 GB is what's been tried.

1. Do section 1's "On Linux", leaving out what the app needs. Both CLIs print
   a link for them to open in their own browser: never copy credentials over
   from another computer. Set the account's full name, which agents are told
   (`sudo chfn -f "Their Name" $USER`), and a git identity, as on any machine
   that commits (`git config --global user.name` and `user.email`).
2. **Tailscale (optional):** install it and `sudo tailscale up
   --hostname=<name>`, and **Ask** them to open the link it prints. Once it's
   on their tailnet, close the server's public SSH port in the cloud's
   firewall and use the tailnet name instead.
3. Clone their fork there and run `./threadbear setup --existing --no-app
   --yes --name <what the sidebar calls it>`. It needs no Convex login and
   makes no deploy key.
4. On the first computer, run the `tb runner add` command it prints, then
   `tb restart` on the server. That gives the server's runner a key of its
   own. Never copy the first computer's main key or deploy key.
5. Turn on lingering once, or the runner stops when nobody is logged in:
   `sudo loginctl enable-linger $USER`.
6. `tb settings full on` there sends its tool output to Convex too, so the
   other machines can show it even when the server's off.
7. **Updates:** the runner follows its checkout's `main`, so keep that
   checkout pulling theirs: a systemd user timer that runs
   `git -C <checkout> pull --ff-only` every few minutes.

The folders keep their macOS names on Linux
(`~/Library/Application Support/Threadbear`), so every path in these docs is
the same. What's left out: everything that needs a Mac, such as the iOS
simulator, Xcode, BrowserBear, ComputerCub and noticing dialogs on the screen.

## 7. A Windows PC as well (optional)

The same, with section 1's "On Windows" and
`node scripts\setup.mjs --existing --yes`. There's usually no ssh into a PC,
so its key comes in a file: setup's last step says how.

## Taking it off again on Windows or Linux

- **Windows:** `node runner\scripts\install-windows.mjs --uninstall` in the
  clone stops the runner and takes its Scheduled Task and `tb` away. The app
  is `%LOCALAPPDATA%\Programs\Threadbear` and the Start menu's Threadbear
  shortcut. Settings and threads are in `%LOCALAPPDATA%\Threadbear`.
- **Linux:** `runner/scripts/install-runner.sh --uninstall` in the clone. The
  app is `~/.local/share/threadbear` and
  `~/.local/share/applications/threadbear.desktop`. Settings and threads are
  in `~/Library/Application Support/Threadbear`.

Deleting that last folder loses the threads' transcripts and the runner's
keys, so **Ask** first.
