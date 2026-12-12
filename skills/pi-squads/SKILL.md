---
name: pi-squads
description: Assemble, check status, park, regroup, add, or retire named teams of AI experts across Pi and Antigravity using pi-squads state files and pi-comms live peer tools.
---

# Manage Squads (`pi-squads` + `pi-comms`)

`pi-squads` keeps squad rosters, shared charters, and expert briefs privately under `~/.pi-squads/` (never dirtying the user's Git repo or SharePoint/cloud-synced working folder). **This live Pi boss session always calls `pi-comms` tools directly** to open, wake, stop, and message windows—so fresh-spawn auto-approval and broker consent stay intact.

## Finding the `pi-squads` CLI
Use `pi-squads` if it is on `$PATH`. Otherwise, run the bundled CLI relative to this loaded `SKILL.md` path:
```sh
node "<dir-of-this-SKILL.md>/../../bin/pi-squads.mjs" <command> ...
```
Always pass `--cwd "<target-workspace>"` if your shell's working directory differs from the user's project folder.

## Core Rules
1. **Never spawn peers out-of-band.** Use `pi-squads ... --json` only for files and manifests; use your own `pi-comms` tools (`comms_agy`, or `comms_peer` once available) for spawning/waking/stopping and `comms_message` / `comms_ask` for briefing.
2. **Runtime check (`pi-comms` v0.5.0 boundary):** In `pi-comms` v0.5.0, Pi's `comms_agy` spawns Antigravity (`agy`) peers only. If any requested seat defaults to `runtime: "pi"` and no `comms_peer` / `comms_pi` tool is present in this Pi session, inform the user upfront before spawning (offer `--runtime agy` to run all seats on Antigravity today, or lead from an Antigravity boss).
3. **Never silently adopt an unexpected `already_online` peer.** If spawn returns `already_online`, confirm with the user before binding or re-spawning with `fresh: true`.
4. **Main owns `CHARTER.md`.** Update `CHARTER.md` with verified decisions and before parking a squad. Never paste full expert contracts into chat—always pass the file paths returned by `pi-squads`.

## Workflows

### 1. Assemble a squad
1. Inspect available experts/formations if needed: `pi-squads experts --json` / `pi-squads formations --json`.
2. Prepare the squad files and launch plan:
   ```sh
   pi-squads prepare <squad> <expert...> [--formation <name>] [--goal "<goal>"] [--runtime agy] --cwd "<workspace>" --json
   ```
3. For each entry in `spawnSpecs`, spawn the window via `comms_agy` (or `comms_peer`):
   ```js
   comms_agy({ action: "spawn", name: spec.peerName, cwd: spec.cwd, model: spec.model })
   ```
4. Record each exact returned `peer.id`:
   ```sh
   pi-squads bind <squad> --role <role> --peer-id <uuid> --cwd "<workspace>" --json
   ```
5. Brief each bound seat using its `kickoffText` (note: `subject` is required on new exchanges):
   - Async: `comms_message({ to: "<peerId>", subject: "Squad <squad> kickoff", text: "<kickoffText>" })`
   - Or wait for 1-line readiness acks in parallel:
     ```js
     comms_ask({
       requests: [{ to: "<peerId>", subject: "Squad <squad> kickoff", text: "<kickoffText>" }],
       timeoutSeconds: 60
     })
     ```

### 2. Status
1. Run `pi-squads status <squad> --cwd "<workspace>" --json`.
2. Reconcile each saved `peerId` against both `comms_peers` and `comms_agy({ action: "list" })` (never treat `squad.json` alone as proof a window is online).

### 3. Park (end of session)
1. Update `CHARTER.md` with agreed decisions, progress, and open items.
2. Run `pi-squads park <squad> --note "<summary>" --cwd "<workspace>" --json`.
3. Stop each entry in `seatsToStop` by exact `peerId`:
   ```js
   comms_agy({ action: "stop", target: "<peerId>" })
   ```

### 4. Regroup (days later)
1. Run `pi-squads regroup <squad> [--focus "<today's focus>"] --cwd "<workspace>" --json`.
2. Wake each entry in `seatsToWake` by exact `peerId`:
   ```js
   comms_agy({ action: "wake", target: "<peerId>" })
   ```
   *(If a peer cannot be resumed and the user approves replacing it with `fresh: true`, run `pi-squads bind` with the new exact UUID.)*
3. Send each woken seat its `reminderText` with a `subject`:
   ```js
   comms_message({ to: "<peerId>", subject: "Squad <squad> regroup", text: "<reminderText>" })
   ```
4. If `pendingSeats` is non-empty, ask the user whether to spawn and bind them too.

### 5. Add or retire a seat
- **Add:** `pi-squads add <squad> <expert> [--role <alias>] [--runtime agy] --cwd "<workspace>" --json` → `comms_agy({ action: "spawn", ... })` → `bind` → `comms_message` with `kickoffText`.
- **Retire:** `pi-squads retire <squad> --role <role> [--reason "<why>"] --cwd "<workspace>" --json` → if `stopTarget` is non-null, call `comms_agy({ action: "stop", target: stopTarget.peerId })`.
