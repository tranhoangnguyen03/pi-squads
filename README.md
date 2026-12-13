# `pi-squads`

Your single Captain's front door for assembling, viewing, parking, regrouping, taking over, and cleaning up mixed-runtime teams of AI experts across **Pi** and **Antigravity (`agy`)** — built cleanly on top of [`pi-comms`](https://github.com/tranhoangnguyen03/pi-comms) (`>= 0.6.1`).

- **One Captain's View (4 tabs):** Open `/squads` in Pi (persistent floating modal), `/pi-squads:squads` in Antigravity, or `pi-squads` in any terminal to see **Squads**, **Experts & Presets**, **all open & saved Windows** (with ownership/leftover status, **Take over here**, and **`c` Clean up**), and a built-in **plain-English Guide & Glossary**.
- **Lineage-safe multi-squad work:** Each Main chat owns only the teammates it opened (`pi-comms` lineage), so running two squads in parallel never collides on names or `"close all"`. `/clear` and `/new` silently carry your squad's windows forward; taking over a leftover squad or cleaning up orphans works either by asking Main in plain English (with one final approval prompt) or in 2 keypresses inside `/squads` → **Windows**.
- **Full mixed-runtime teams:** Lead a mixed Pi + Antigravity squad from either Pi or Antigravity via `comms_windows` — no single-runtime limits.
- **Private by default (`~/.pi-squads/`):** Never drops hidden files into your Git repo or cloud-synced folders (SharePoint, Dropbox, OneDrive).
- **Composable experts:** Six built-in specialists (`backend-engineer`, `frontend-engineer`, `product-designer`, `devops-engineer`, `security-reviewer`, `product-marketer`), three ready-made presets (`backend-ship`, `product-design`, `gtm-launch`), and one-command custom experts (`pi-squads create-expert`).
- **Ownership-split shared memory:**
  - `CHARTER.md` — only **Main** updates it (shared goal, agreed decisions, roster, links)
  - `members/<role>.md` — each expert owns only their own role & running notes
  - `log.md` — append-only dated bulletin board
  - `artifacts/` — shared deliverables folder
- **Ownership implies approval:** `pi-squads` manages files, briefs, and the Captain's View; your live Main session calls `comms_windows` directly so spawning, taking over, and `/clear` carry-over automatically keep chat approval intact (while respecting explicit revokes).

## Installation

### Pi
```sh
pi install /path/to/pi-squads   # or npm:pi-squads once published
```
Pi automatically loads both the **`/squads`** interactive Captain's View extension (`extensions/pi-squads.mjs`) and the `pi-squads` skill (`skills/pi-squads/SKILL.md`).

### Antigravity (`agy`)
Install the self-contained Antigravity plugin (includes `/pi-squads:squads`, `pi-squads` skill, `bin/`, `src/`, and `catalog/`):
```sh
node /path/to/pi-squads/bin/pi-squads.mjs install-agy
```
This installs to `~/.gemini/config/plugins/pi-squads` by default (use `--target <dir>` for an isolated test home).

### Optional global CLI
```sh
npm install -g /path/to/pi-squads
```

## Quick Usage

```sh
# Open the interactive 4-tab Captain's View (Squads, Experts, Windows, Guide)
pi-squads

# Or view any single card non-interactively (works great in chat or scripts)
pi-squads admin squads
pi-squads admin experts
pi-squads admin windows
pi-squads guide

# Inspect or add experts & presets
pi-squads experts
pi-squads expert backend-engineer
pi-squads create-expert data-analyst --title "Data Analyst" --runtime pi --summary "SQL, metrics, cohort checks"
pi-squads formations

# Clean up leftover windows (dry-run preview by default)
pi-comms cleanup
pi-comms cleanup --mode close_orphans

# Squad lifecycle (run by Main alongside pi-comms comms_windows)
pi-squads prepare checkout backend:backend-engineer designer:product-designer --goal "Redesign checkout flow" --json
pi-squads bind checkout backend=<uuid1> designer=<uuid2> --json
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
