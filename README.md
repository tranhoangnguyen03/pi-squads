# `pi-squads`

Assemble, park, and regroup named teams of AI experts across **Pi** and **Antigravity (`agy`)**—built cleanly on top of [`pi-comms`](https://github.com/tranhoangnguyen03/pi-comms).

- **Private by default (`~/.pi-squads/`):** Never drops hidden files into your Git repo or cloud-synced folders (SharePoint, Dropbox, OneDrive).
- **Composable experts, not rigid packs:** Each expert is one small `.md` file (`backend-engineer`, `frontend-engineer`, `product-designer`, `devops-engineer`, `security-reviewer`, `product-marketer`, or your own custom roles under `~/.pi-squads/experts/`).
- **Ownership-split shared memory:**
  - `CHARTER.md` — only **Main** updates it (shared goal, agreed decisions, links)
  - `members/<role>.md` — each expert owns only their own role & running notes
  - `log.md` — append-only dated bulletin board
  - `artifacts/` — shared deliverables folder
- **Preserves `pi-comms` security & auto-approval:** `pi-squads` manages files, briefs, and rosters only; your live Main session calls `pi-comms` directly to open, wake, stop, and message windows.

## Quick start

```sh
# 1. Inspect bundled experts & formations
node bin/pi-squads.mjs experts
node bin/pi-squads.mjs formations

# 2. Prepare a squad for your current working folder
node bin/pi-squads.mjs prepare checkout backend-engineer product-designer --goal "Redesign checkout flow" --json

# 3. Your Main session (Pi or Antigravity) spawns each window via pi-comms,
#    then binds each returned exact peer UUID:
node bin/pi-squads.mjs bind checkout --role backend --peer-id <uuid> --json

# 4. Park at end of day, regroup days later:
node bin/pi-squads.mjs park checkout --note "API audit complete" --json
node bin/pi-squads.mjs regroup checkout --focus "Build promo-code endpoint" --json
```

## Documentation

- [Plain-English User Flows & Playbook](docs/PLAYBOOK.md) — all 8 day-to-day scenarios with diagrams and an early-warning trouble checklist.
- [Cross-Repo Architecture & Contract Plan](docs/ARCHITECTURE.md) — boundary between `pi-comms` and `pi-squads`, council findings, and phased roadmap.

## Tests

```sh
npm test
```
