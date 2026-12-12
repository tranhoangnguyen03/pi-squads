---
name: pi-squads
description: Assemble, inspect, park, regroup, add, or retire mixed-runtime teams of Pi and Antigravity experts from Pi using pi-squads state files and pi-comms comms_windows.
---

# Manage Squads (`pi-squads` + `pi-comms`)

`pi-squads` keeps squad rosters, shared charters, and expert briefs privately under `~/.pi-squads/` (never dirtying the user's Git repo or SharePoint/cloud-synced working folder). **This live Pi boss session always calls `pi-comms` tools directly** to open, wake, stop, and message windows—so fresh-spawn auto-approval and broker consent stay intact.

Users can also open the **Captain's 4-tab Admin View** anytime with **`/squads`** (Squads, Experts & Presets, Windows, and Guide & Glossary).

## Finding the `pi-squads` CLI
Use `pi-squads` if it is on `$PATH`. Otherwise, run the bundled CLI relative to this loaded `SKILL.md` path:
```sh
node "<dir-of-this-SKILL.md>/../../bin/pi-squads.mjs" <command> ...
```
Always pass `--cwd "<target-workspace>"` if your shell's working directory differs from the user's project folder. Run `pi-squads` mutations one at a time (or use batch `bind`).

## Prerequisites & Core Rules
1. **Verify `pi-comms` tools exist before `prepare`:** Ensure `comms_windows`, `comms_peers`, `comms_message`, and `comms_ask` are loaded in this Pi session (`pi-comms >= 0.6.0`; install and `/reload` if missing).
2. **Never spawn peers out-of-band.** Use `pi-squads ... --json` only for files and manifests; use `comms_windows` to spawn/list/wake/stop both **Pi** and **Antigravity** windows, and `comms_message` / `comms_ask` to brief experts.
3. **Full mixed-runtime support:** Pass each seat's `spec.runtime` (`"pi"` or `"agy"`) to `comms_windows({ action: "spawn", runtime: spec.runtime, ... })`. Omit `runtime` overrides on `prepare` to use each expert/formation's default runtime, or pass `--runtime role=pi|agy` to customize specific seats.
4. **Permissions note (Antigravity windows):** Spawned Antigravity windows run autonomously by default; pass `askPermissions: true` on `comms_windows` if the user wants interactive tool approval inside child Antigravity windows.
5. **Never silently adopt an unexpected `already_online` peer.** Pause and confirm with the user before binding or re-spawning with `fresh: true`.
6. **Main owns `CHARTER.md`.** Update `CHARTER.md` with verified decisions and before parking a squad.

## Workflows

### 1. Show Captain's View, Experts, Formations, or Guide
- Show the formatted cards directly: `pi-squads admin [squads|experts|windows|guide|all] --cwd "<workspace>"`
- Or inspect structured lists: `pi-squads experts --json`, `pi-squads formations --json`, `pi-squads guide --json`.
- Create a custom expert: `pi-squads create-expert <id> --title "<Title>" --runtime <pi|agy> --summary "<Summary>" --json`.

### 2. Assemble a squad
1. Prepare the squad files and launch plan (`--dry-run` previews without writing):
   ```sh
   pi-squads prepare <squad> <expert...> [--formation <name>] [--goal "<goal>"] [--runtime <pi|agy | role=pi|agy>] --cwd "<workspace>" --json
   ```
2. For each entry in `spawnSpecs`, spawn the window via `comms_windows` (**include `model` only when `spec.model` is present**):
   ```js
   comms_windows({ action: "spawn", runtime: spec.runtime, name: spec.peerName, cwd: spec.cwd /*, model: spec.model */ })
   ```
3. Record all exact returned `peer.id` UUIDs in one batch call:
   ```sh
   pi-squads bind <squad> <role1>=<uuid1> <role2>=<uuid2> --cwd "<workspace>" --json
   ```
4. Brief each bound seat using its `kickoffText` (`subject` is required on new exchanges):
   - Async: `comms_message({ to: "<peerId>", subject: "Squad <squad> kickoff", text: "<kickoffText>" })`
   - Or collect 1-line readiness acks in parallel:
     ```js
     comms_ask({
       requests: [{ to: "<peerId>", subject: "Squad <squad> kickoff", text: "<kickoffText>" }],
       timeoutSeconds: 60
     })
     ```

### 3. Status
1. Run `pi-squads status <squad> --cwd "<workspace>" --json` (also returns `kickoffText` per seat).
2. Reconcile each saved `peerId` against `comms_peers` and `comms_windows({ action: "list" })`.

### 4. Park (end of session)
1. Update `CHARTER.md` with agreed decisions, progress, and open items.
2. Run `pi-squads park <squad> --note "<summary>" --cwd "<workspace>" --json`.
3. Stop each seat in `seatsToStop` by exact `peerId` (auto-detects Pi vs Antigravity; `PEER_NOT_FOUND` means already closed):
   ```js
   comms_windows({ action: "stop", target: "<peerId>" })
   ```

### 5. Regroup (days later)
1. Run `pi-squads regroup <squad> [--focus "<today's focus>"] --cwd "<workspace>" --json`.
2. Wake each seat in `seatsToWake` by exact `peerId` (works for both Pi and Antigravity seats):
   ```js
   comms_windows({ action: "wake", target: "<peerId>" })
   ```
   - If wake fails (e.g. `TRANSCRIPT_NOT_FOUND`) and the user approves replacing the seat, spawn with `comms_windows({ action: "spawn", runtime: seat.runtime, name: seat.peerName, cwd: seat.cwd, fresh: true /*, model: seat.model when present */ })` and run `pi-squads bind <squad> <role>=<newUuid>`.
   - If you are in a **new** Main session (not the original one that spawned the squad), verify approval via `comms_peers` before messaging.
3. Send each woken seat its `reminderText` with a `subject`:
   ```js
   comms_message({ to: "<peerId>", subject: "Squad <squad> regroup", text: "<reminderText>" })
   ```
4. If `pendingSeats` is non-empty, ask the user whether to spawn, `bind`, and brief them via `comms_message` using each seat's `kickoffText`.

### 6. Add or retire a seat
- **Add:** `pi-squads add <squad> <expert> [--role <alias>] [--runtime <pi|agy>] --cwd "<workspace>" --json` → `comms_windows({ action: "spawn", runtime: seat.runtime, ... })` → `bind` → `comms_message` with `subject` and `kickoffText`.
- **Retire:** `pi-squads retire <squad> --role <role> [--reason "<why>"] --cwd "<workspace>" --json` → if `stopTarget` is non-null, call `comms_windows({ action: "stop", target: stopTarget.peerId })`.
