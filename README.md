# `pi-squads`

Assemble, park, and regroup named teams of AI experts across **Pi** and **Antigravity (`agy`)**—built cleanly on top of [`pi-comms`](https://github.com/tranhoangnguyen03/pi-comms) (`>= 0.5.0`).

- **Private by default (`~/.pi-squads/`):** Never drops hidden files into your Git repo or cloud-synced folders (SharePoint, Dropbox, OneDrive).
- **Composable experts, not rigid packs:** Each expert is one small `.md` file (`backend-engineer`, `frontend-engineer`, `product-designer`, `devops-engineer`, `security-reviewer`, `product-marketer`, or your own custom roles under `~/.pi-squads/experts/`).
- **Ownership-split shared memory:**
  - `CHARTER.md` — only **Main** updates it (shared goal, agreed decisions, roster, links)
  - `members/<role>.md` — each expert owns only their own role & running notes
  - `log.md` — append-only dated bulletin board
  - `artifacts/` — shared deliverables folder
- **Preserves `pi-comms` security & auto-approval:** `pi-squads` manages files, briefs, and rosters only; your live Main session calls `pi-comms` directly to open, wake, stop, and message windows.

## Installation

### Pi
```sh
pi install /path/to/pi-squads   # or npm:pi-squads once published
```
Pi automatically loads `skills/pi-squads/SKILL.md`, which invokes the bundled `bin/pi-squads.mjs` even if `pi-squads` is not globally on `$PATH`.

### Antigravity (`agy`)
Install the self-contained Antigravity plugin (includes `SKILL.md` + `bin/`, `src/`, and `catalog/`):
```sh
node /path/to/pi-squads/bin/pi-squads.mjs install-agy
```
This installs to `~/.gemini/config/plugins/pi-squads` by default (use `--target <dir>` for an isolated test home).

### Optional global CLI
```sh
npm install -g /path/to/pi-squads
```

## Quick CLI usage

```sh
# 1. Inspect bundled experts & formations
pi-squads experts
pi-squads formations

# 2. Prepare a squad for your current working folder
pi-squads prepare checkout backend-engineer product-designer --goal "Redesign checkout flow" --json

# 3. Your Main session (Pi or Antigravity) spawns each window via pi-comms,
#    then binds each returned exact peer UUID:
pi-squads bind checkout --role backend --peer-id <uuid> --json

# 4. Park at end of day, regroup days later:
pi-squads park checkout --note "API audit complete" --json
pi-squads regroup checkout --focus "Build promo-code endpoint" --json
```

## Documentation

- [Plain-English User Flows & Playbook](docs/PLAYBOOK.md) — all 8 day-to-day scenarios with diagrams and an early-warning trouble checklist.
- [Cross-Repo Architecture & Contract Plan](docs/ARCHITECTURE.md) — boundary between `pi-comms` and `pi-squads`, council findings, and phased roadmap.

## Tests

```sh
npm test
```
