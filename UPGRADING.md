# Upgrading

## 0.2.x → 0.3.0

Up to 0.2.x the project was called accrue. From 0.3.0 it is called diversify everywhere: packages, environment
variables, the database file, Docker and MCP. What an existing installation wrote carries over by itself:

- **Your vault is unchanged.** The same master password and passkeys unlock it. Backups made by 0.2 restore in 0.3,
  and backups made by 0.3 restore in 0.2.
- **The database file** `accrue.sqlite` is renamed to `diversify.sqlite` on the first start. The log says
  `Migrated data file accrue.sqlite -> diversify.sqlite`.
- **`ACCRUE_*` variables** keep working until 0.4.0. At start-up one warning lists each old name and its
  `DIVERSIFY_*` replacement.
- **Signed-in sessions, theme, language and Home layout** carry over.
- **MCP:** `accrue-mcp` and the `accrue://guide` resource keep working until 0.4.0, each with a deprecation warning.

**Docker needs your help with one thing: the data volume.** The new `docker-compose.yml` names the service
`diversify` (it was `accrue`) and the data volume `diversify-data`. The old volume's name was the project folder's
name plus `_accrue-data`, usually `diversify_accrue-data`. If you start the new version without the steps below, two
things go wrong:

- it gets a new, empty volume, and the panel asks you to set a new password, while the keys of your wallets stay in
  the old volume;
- the old `accrue` container keeps running next to it, holding port 8787 and the old database.

Nothing is lost if this happens: stop, don't set a new password, and follow the steps.

### Docker Compose

1. **Stop the old stack while the old version is still checked out, before `git pull`:**

   ```sh
   docker compose --profile on-demand down --remove-orphans
   ```

   Only the old `docker-compose.yml` knows the `accrue` and `accrue-on-demand` containers. Once the new file is in
   place, compose no longer manages them, and the old engine keeps running. `down` does not delete volumes. Never add
   `-v` here.

2. **Find the real name of the old volume:**

   ```sh
   docker volume ls | grep accrue-data
   ```

   Usually it is `diversify_accrue-data`, or `accrue_accrue-data` if you cloned into a folder named `accrue`. Below it
   is called `<old_volume>`.

3. **Bring the data along.** Choose one option.

   **Option A (recommended): copy it into the new volume.** The old volume is mounted read-only and stays as it was,
   so it is also your way back.

   ```sh
   docker volume create diversify-data
   docker run --rm -v <old_volume>:/from:ro -v diversify-data:/to alpine sh -c 'cp -a /from/. /to/'
   ```

   **Option B: keep using the old volume.** Add this line to `.env` (next to `docker-compose.yml`):

   ```sh
   DIVERSIFY_DATA_VOLUME=<old_volume>
   ```

   Compose may warn that the volume "already exists but was not created by Docker Compose". That is expected. The
   database file inside the volume is renamed on the first start (see [Rolling back](#rolling-back-to-02x)).

4. **Rename the variables in `.env` to `DIVERSIFY_*`.** The `ACCRUE_*` names work until 0.4.0, but renaming them now
   is simpler:

   ```sh
   sed -i.bak 's/ACCRUE_/DIVERSIFY_/g' .env    # keeps the previous file as .env.bak
   ```

   This step is **required** if `.env` sets `ACCRUE_HOST`, `ACCRUE_PORT`, `ACCRUE_DATA_DIR` or `ACCRUE_MODE`. The
   compose file sets `DIVERSIFY_HOST`, `DIVERSIFY_PORT`, `DIVERSIFY_DATA_DIR` and, for the on-demand service,
   `DIVERSIFY_MODE` inside the container. If both names are set to different values, the server refuses to start and
   names both (`Conflicting settings: …`). It does not guess which one you meant. `ACCRUE_PORT` also chose the port
   published on the host: the new compose file reads `DIVERSIFY_PORT` for that.

5. **Update and start:**

   ```sh
   git pull
   docker compose up -d --build
   docker compose logs diversify
   ```

   The log shows `Migrated data file accrue.sqlite -> diversify.sqlite`. If it shows
   `No data found in /data. If you are upgrading from accrue 0.2.x with Docker …` instead, stop
   (`docker compose down`), do not set a password in the panel, and go back to step 3.

   If you edited `docker-compose.yml` yourself (secrets, `NODE_OPTIONS`, `mem_limit`), `git pull` stops on your
   changes. Run `git stash` first, pull, then make the same edits in the new file under the new names (see step 7).
   An override file such as `docker-compose.override.yml` avoids this next time.

   To use the published image instead of building, pull it and tag it with the name the compose file uses. Then
   start without `--build`:

   ```sh
   docker pull ghcr.io/hlibsuslov/diversify:0.3.0 && docker tag ghcr.io/hlibsuslov/diversify:0.3.0 diversify:local
   docker compose up -d
   ```

6. **Check, then clean up.** Open the panel and unlock it with your existing password. Check that your wallets show
   the same addresses and that your strategies are there. Only then delete the old volume (option A only: with
   option B it is the volume in use):

   ```sh
   docker volume rm <old_volume>
   ```

7. **Other names that changed:**

   | Before | Now |
   |---|---|
   | service and container `accrue` | `diversify` (`docker compose logs diversify`, `docker logs diversify`) |
   | `accrue-on-demand` | `diversify-on-demand` |
   | image `accrue:local` | `diversify:local` |
   | `ACCRUE_MASTER_PASSWORD_FILE: /run/secrets/master_password` | `DIVERSIFY_MASTER_PASSWORD_FILE: /run/secrets/master_password` |
   | `ACCRUE_EXIT_WHEN_IDLE_SEC`, every other `ACCRUE_*` | `DIVERSIFY_EXIT_WHEN_IDLE_SEC`, `DIVERSIFY_*` |
   | `docker compose exec accrue node apps/server/src/cli.ts …` | `docker compose exec diversify node apps/server/src/cli.ts …` |

   Update scripts, cron jobs and backup commands that use these names.

**Values you set inside the container yourself** (in your own compose file, an override file or `docker run -e`)
keep working under their `ACCRUE_*` names until 0.4.0. One exception: the image now sets `DIVERSIFY_HOST=0.0.0.0` and
`DIVERSIFY_DATA_DIR=/data` itself. The old compose file set the same values under the `ACCRUE_*` names, and equal
values are fine. If you set `ACCRUE_HOST` or `ACCRUE_DATA_DIR` to something else, the server refuses to start. Set
`DIVERSIFY_HOST` or `DIVERSIFY_DATA_DIR` instead.

### Without Docker (Node)

1. Stop the running engine.
2. Update and rebuild the panel:

   ```sh
   git pull
   pnpm install --frozen-lockfile
   pnpm --filter @diversify/web build
   ```

3. Rename the variables in `.env` (optional until 0.4.0; the same `sed` as in step 4 above). Also rename them in
   service files (systemd `Environment=`, launchd, a process manager), if you set any there.
4. Start with `pnpm start`. The first start renames `accrue.sqlite` in the data directory (`./data` unless
   `DIVERSIFY_DATA_DIR` says otherwise) and logs `Migrated data file accrue.sqlite -> diversify.sqlite`.
5. Unlock with your existing password and check your wallets.

MCP clients: the command is now `diversify-mcp` and its variables are `DIVERSIFY_URL` and `DIVERSIFY_API_KEY`. The
old names work until 0.4.0.

### If something goes wrong

- **`No data found in /data …` in the log, or the panel asks you to set a password:** the engine runs on an empty
  volume. Run `docker compose down`, don't set a password, and do step 3.
- **`Both accrue.sqlite … and diversify.sqlite are in …`:** the engine was started once on an empty volume, and the
  old data was copied in afterwards. Nothing was changed. Usually `diversify.sqlite` is the new, empty file: move it
  (and its `-wal` and `-shm` files) out of the directory, then start again.
- **`Another instance (older version) is running …` or `port is already allocated`:** the old container is still
  running. Stop it with the old compose file (`docker compose down --remove-orphans`), or with
  `docker stop accrue && docker rm accrue`.
- **`Conflicting settings: …`:** an `ACCRUE_*` and a `DIVERSIFY_*` variable say different things. See step 4.

### Rolling back to 0.2.x

The vault format did not change, so 0.2 can open the data again.

- **Docker, option A:** the old volume is as it was before the upgrade. Changes made under 0.3 are not in it. Stop
  0.3 (`docker compose down --remove-orphans`), `git checkout v0.2.0`, then `docker compose up -d --build`.
- **Docker, option B, and Node:** stop 0.3, then rename `diversify.sqlite` (and `diversify.sqlite-wal` and
  `diversify.sqlite-shm`, if present) back to `accrue.sqlite…` and delete `diversify.lock`. In a volume:

  ```sh
  docker run --rm -v <volume>:/data alpine sh -c \
    'cd /data && for f in diversify.sqlite*; do mv "$f" "accrue${f#diversify}"; done; rm -f diversify.lock'
  ```

  Then check out `v0.2.0` and start it.
