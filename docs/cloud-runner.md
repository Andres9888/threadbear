# Personal cloud runner on Fly

This developer trial gives several threads one private Linux machine. The
[setup script](../runner/scripts/fly-runner.ts) starts the ordinary runner,
which checks in with Convex under one runner ID. Its disk keeps the runner
history and working files when the machine stops. The earlier
[per-thread boxes](virtual-runners.md) have a separate lifecycle.

**You control power during this trial.** A running machine costs money until
you stop it. A stopped machine still incurs storage charges. See
[Fly pricing](https://fly.io/docs/about/pricing/). Automatic wake, agent CLI
installation and updates are separate work. Use disposable test data.
The encrypted 3 GB volume has automatic backups turned off.

## First setup

Use a new, dedicated Fly app with no public IPs, services or other machines.
Fly app secrets are available to every machine you create in that app.
Use Node 24, flyctl and an app-scoped Fly token in `FLY_API_TOKEN`. Keep that
token on the provisioning computer. Use a test Threadbear deployment and
a fresh runner ID. Run these commands yourself in a terminal on the owner
runner, from the root of the checkout.

```bash
# Set APP to the dedicated app and URL to your Convex deployment URL.
ID=cloud-test
REV=$(git rev-parse HEAD)  # use a trusted commit published on mikecann/threadbear
(
  set -eu
  private=$(mktemp -d)
  trap 'rm -f "$private/key"; rmdir "$private"' EXIT
  tb runner add "$ID" --id "$ID" --out "$private/key"
  { printf 'TB_RUNNER_KEY='; cat "$private/key"; } | flyctl secrets import --stage -a "$APP"
)
```

Check the key was staged before continuing. This issues a dedicated
[runner key](protocol/keys.md). Never put an owner key in the app.

## Create or check

```bash
node runner/scripts/fly-runner.ts "$APP" iad "$ID" "$URL" "$REV"
```

Run one setup at a time per app. The script prints the machine ID, volume ID
and Fly state. It does not wait for a heartbeat. The first boot downloads the
selected public revision from GitHub and installs the locked dependencies from
npm under the unprivileged `node` user. The [boot script](../runner/scripts/fly-runner.sh)
keeps the home at `/data`, runner data at `/data/.threadbear` and a work folder
at `/data/work`. Verify the named runner appears in Threadbear before using it.

If a response is lost, inspect both lists below and let any in-progress create
settle. Repeat only the create or check command with the same arguments. It
can finish a partial setup with an unattached volume. It leaves a matching
machine alone even when stopped. An unexpected disk or machine needs review.
Use `flyctl machine stop MACHINE_ID -a "$APP"` and
`flyctl machine start MACHINE_ID -a "$APP"` to exercise a restart.

## Cleanup

List both resources even after a failed setup. A volume can exist without a
machine. Check the IDs against the trial before removing anything.

```bash
flyctl machine list -a "$APP"
flyctl volumes list -a "$APP"
```

Once you have saved any work you want to keep, stop and destroy the trial
machine. Destroying the volume discards its files. Revoke the trial runner's
access from the owner runner and remove the staged secret.

```bash
flyctl machine stop MACHINE_ID -a "$APP"
flyctl machine destroy MACHINE_ID -a "$APP"
flyctl volumes destroy VOLUME_ID -a "$APP"
tb runner revoke "$ID"
flyctl secrets unset TB_RUNNER_KEY --stage -a "$APP"
```

Repeat both lists and check that no running or stopped trial machine or
allocated trial volume remains.
