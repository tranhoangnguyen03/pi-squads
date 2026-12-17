# `pi-squads`

Your single Captain's front door for assembling, viewing, parking, regrouping, taking over, and cleaning up mixed-runtime teams of AI experts across **Pi** and **Antigravity (`agy`)** — built cleanly on top of [`pi-comms`](https://github.com/tranhoangnguyen03/pi-comms) (`>= 0.6.1`).

- **One Captain's View (Pi modal + Antigravity snapshot):**
  - **On Pi:** Open `/squads` for the interactive floating 4-tab modal (**Squads**, **Experts & Presets**, **Windows** with **Take over here** & **`c` Clean up**, and **Guide**).
  - **On Antigravity:** Run `/pi-squads:squads` for a clean plain-English snapshot card in chat, then just tell Main what to do next in plain English (Antigravity has no floating interactive UI, so Main acts as your cockpit).
  - **In any terminal:** Run `pi-squads` (interactive terminal view) or `pi-squads doctor` (quick health & version check).
- **Lineage-safe multi-squad work:** Each Main chat owns only the teammates it opened (`pi-comms` lineage), so running two squads in parallel never collides on names or `"close all"`. `/clear` and `/new` clear Main's own conversation memory while silently carrying your squad's windows and non-revoked approvals forward; taking over a leftover squad or cleaning up orphans works by asking Main in plain English (with one native confirmation prompt) — or via Pi's `/squads` → **Windows** shortcuts.
- **Full mixed-runtime teams:** Lead a mixed Pi + Antigravity squad from either Pi or Antigravity via `comms_windows` — no single-runtime limits.
- **Private by default (`~/.pi-squads/`):** Never drops hidden files into your Git repo or cloud-synced folders (SharePoint, Dropbox, OneDrive).
- **Composable Specialist Roster (`v0.2b`):**
  - Six upgraded built-in specialists (`backend-engineer`, `frontend-engineer`, `product-designer`, `devops-engineer`, `security-reviewer`, `product-marketer`) with `pickMe` selection metadata and 5 structured sections (`quality`, `limits`, `handback`, `fieldTips`, `guides`).
  - Optional **House Playbook** (`pi-squads playbook set --must ... --default ...`) with `MUST` rules always on top of every frozen brief and pre-launch conflict surfacing.
  - **Structured partial Project Overrides** (`pi-squads override-expert ...`) shared across linked Git worktrees (`add` or `replace` per fixed section key; merged once before freezing).
  - **Custom Team Presets** (`pi-squads create-formation ...`) stored as pure specialist ID lists with stop-on-retired launch guards, copied on-demand deeper guides, cross-app model compatibility checks, and expanded `pi-squads doctor` catalog diagnostics.
- **Ownership-split shared memory & per-project continuity (`v0.2a`):**
  - `CHARTER.md` — only **Main** updates it (shared goal, mission metadata, agreed decisions, roster, links)
  - `members/<role>.brief.md` (frozen resolved role contract) + `members/<role>.md` (each expert's writable running notebook)
  - `log.md` — append-only dated bulletin board
  - `checkpoints/` + `artifacts/` — dated `CP-*.md` milestones, `CLOSEOUT.md` mission wrap-ups, and shared deliverables
  - `~/.pi-squads/projects/<projectKey>/memory/` — private per-project memory of **Open Loose Ends** (permanent IDs, never silently resurrected once closed) and opt-in **Approved Lessons**; shared across linked Git worktrees of the same repo while keeping each squad tied to its exact checkout folder.
- **Work-aware continuity & safe lifecycle:**
  - **Checkpoint** (`pi-squads checkpoint`) saves mid-mission progress, branch/commit/dirty state, and deliberate loose ends while keeping windows open — and feeds replacement or independent reviewer briefs automatically.
  - **Work-aware Finish** (`pi-squads finish --preview` → `finish` → `finish-confirm`) checks busy, foreign, or shared windows first, seals `CLOSEOUT.md` and project memory before stopping windows, safely retries partial closures (`closeout_incomplete`) without duplicating records, and archives finished missions read-only.
  - **Unified Work + Window truth:** `status`, `finish --preview`, and Captain's View share one reconciler separating work state from real live window state.
- **Ownership implies approval:** `pi-squads` manages files, briefs, and the Captain's View; your live Main session calls `comms_windows` directly so spawning, taking over, and `/clear` carry-over automatically keep chat approval intact (while respecting explicit revokes).

## Installation

### Pi
```sh
pi install npm:pi-squads
```
Pi automatically loads both the **`/squads`** interactive Captain's View extension (`extensions/pi-squads.mjs`) and the `pi-squads` skill (`skills/pi-squads/SKILL.md`).

### Antigravity (`agy`)
Install the self-contained Antigravity plugin (includes `/pi-squads:squads`, `pi-squads` skill, `bin/`, `src/`, and `catalog/`):
```sh
npx pi-squads install-agy
```
This installs to `~/.gemini/config/plugins/pi-squads` by default (use `--target <dir>` for an isolated test home).

### Optional global CLI
```sh
npm install -g pi-squads
```

## Publishing a release

Update `version` in `package.json` and publish a GitHub Release tagged `v<version>` at that commit. `.github/workflows/publish.yml` tests the tagged source on Node 24 and publishes the package to npm using trusted publishing. Stable releases use `latest`; prereleases use `next`.

## First 3 Minutes (Onboarding)

1. **Check that everything is wired up and on `pi-comms >= 0.6.1`:**
   ```sh
   pi-squads doctor
   ```
   *(If `pi-comms` is missing or older than `0.6.1`, `doctor` prints the exact upgrade command.)*
2. **Connect your Main chat:**
   - **On Pi:** Connects automatically when Pi starts.
   - **On Antigravity:** In a manually opened chat, run `/pi-comms:comms-connect` once (spawned teammates connect automatically).
3. **Run the 30-second round-trip test** — copy-paste this to Main:
   > *"Walk me through opening one teammate, asking them to say hello and report their folder, then closing them cleanly."*
   - Proves your version match, live connection, visible teammate window, zero-nag auto-approval, a real reply back, and a clean close. *(On Antigravity, teammate replies arrive once Main finishes its turn.)*
4. **Open your cockpit:** `/squads` in Pi (interactive modal) or `/pi-squads:squads` in Antigravity (snapshot card + tell Main your next step).

## Quick Usage

```sh
# Check setup, pi-comms version compatibility, and plugins
pi-squads doctor

# Open the interactive 4-tab Captain's View (in a terminal)
pi-squads

# Or view any single card non-interactively (works great in chat or scripts)
pi-squads admin squads
pi-squads admin experts
pi-squads admin windows
pi-squads guide

# Inspect, customize, or retire experts, presets & House Playbook
pi-squads experts --index
pi-squads expert backend-engineer
pi-squads create-expert data-analyst --title "Data Analyst" --group data --runtime pi --summary "SQL, metrics, cohort checks"
pi-squads override-expert backend-engineer --section quality --action add --item "Prefer PostgreSQL migrations with rollback scripts"
pi-squads add-tip backend-engineer "Always verify webhook idempotency keys"
pi-squads retire-expert product-marketer --reason "Not needed for internal tools"
pi-squads playbook set --must "Never push to main without Captain approval" --default "Prefer small reversible diffs"
pi-squads formations
pi-squads create-formation api-core backend:backend-engineer reviewer:security-reviewer --description "Core API + security review"

# Clean up leftover windows (dry-run preview by default)
pi-comms cleanup
pi-comms cleanup --mode close_orphans

# Squad lifecycle (run by Main alongside pi-comms comms_windows — receipt-verified)
pi-squads prepare checkout backend:backend-engineer designer:product-designer --goal "Redesign checkout flow" --area checkout --json
pi-squads bind checkout backend=<uuid1> designer=<uuid2> --json
pi-squads status checkout --caller-id <self-uuid> --json
pi-squads checkpoint checkout --summary "Payment API audited; UI copy next" --loose-end "Add retry backoff for 429s" --json
pi-squads park checkout --note "API audit complete" --json
pi-squads receipts checkout --op park backend=closed designer=closed --json
pi-squads regroup checkout --focus "Build promo-code endpoint" --json
pi-squads receipts checkout --op regroup backend=woken designer=woken --json
pi-squads finish checkout --preview --caller-id <self-uuid> --confirmed backend,designer --json
pi-squads finish checkout --summary "Checkout shipped" --outcome met --loose-end "LE-001: Add retry backoff for 429s" --caller-id <self-uuid> --json
pi-squads finish-confirm checkout backend=closed designer=closed --json

# Per-project memory (open loose ends & approved lessons)
pi-squads memory show
pi-squads memory resolve LE-001 --status done --note "Merged in PR #42"
pi-squads memory lesson "Always test webhook retries with idempotency keys" --area checkout
pi-squads memory projects
```

## Documentation

- [Plain-English User Flows & Playbook](docs/PLAYBOOK.md) — First 3 Minutes guide, all 10 day-to-day scenarios (with Pi & Antigravity notes), and an early-warning trouble checklist.
- [Cross-Repo Architecture & Contract Plan](docs/ARCHITECTURE.md) — authoritative Pi vs Antigravity Platform Capability Matrix, minimum `pi-comms >= 0.6.1` version contract, and boundary between `pi-comms` and `pi-squads`.

## Tests

```sh
npm test
```
