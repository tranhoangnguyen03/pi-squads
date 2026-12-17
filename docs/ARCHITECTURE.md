# `pi-squads` & `pi-comms` — Cross-Repo Architecture & Contract Plan

> **Purpose:** Single source of truth for coordinating two repositories:
> - **[`pi-comms`](file:///Users/davidus-tranus/Github/pi-comms)** — transport, broker consent, exact-session identity, and visible peer lifecycle across Pi and Antigravity (`agy`).
> - **`pi-squads`** (new separate repo) — composable experts, saved rehydratable squads, shared squad charters, and squad lifecycle UX built purely on top of `pi-comms`'s public contract.

---

## 1. Core Architectural Decisions (Council-Validated)

A 4-member read-only council (**Codex / GPT-6.3-Astra**, **Claude / Opus 5.5**, **Pi / `pi-astra`**, and **AGY & Security research subagent**) audited `pi-comms` at `feat/visible-peer-launchers` (`85b7182`) and converged on three non-negotiable architectural rules:

> [!IMPORTANT]
> 1. **Separate repo, NOT a separate spawning daemon.** `pi-comms`'s broker ([broker.ts](file:///Users/davidus-tranus/Github/pi-comms/src/transport/broker/broker.ts#L1163-L1208)) authorizes `pair_decision` strictly for pairs containing the caller's live `session.info.id`, and auto-approves brand-new peers (`action === 'spawned'`) only inside the boss session's adapter ([extension.ts](file:///Users/davidus-tranus/Github/pi-comms/src/adapters/pi/extension.ts#L862-L911), [adapter.ts](file:///Users/davidus-tranus/Github/pi-comms/src/adapters/antigravity/adapter.ts#L2002-L2049)). Spawning **must** remain inside the boss session's `pi-comms` tools—never out-of-band in an external CLI, and never via a forged "approve arbitrary pair" endpoint.
> 2. **Brief by file-pointer kickoff message, NOT CLI prompt flags (v0.1).** Passing inline role prompts via CLI flags breaks on Windows `.cmd` wrappers ([paths.ts](file:///Users/davidus-tranus/Github/pi-comms/src/adapters/antigravity/paths.ts#L178-L202)), has no native `--append-system-prompt` equivalent on `agy`, and silently vanishes on Pi `wake` ([pi-launcher.ts](file:///Users/davidus-tranus/Github/pi-comms/src/adapters/antigravity/pi-launcher.ts#L776-L777)). Instead, `pi-squads` renders brief files under private `~/.pi-squads/workspaces/<workspace-id>/<squad>/` (`members/<role>.md` + `CHARTER.md`)—keeping Git repos and cloud-synced folders like SharePoint completely clean—and the boss sends a ~40-token pointer kickoff via `comms_message` (re-sending the 1-line pointer on `regroup` to survive compaction).
> 3. **Bind squad seats to exact UUIDs (`peerId`), never display names.** `pi-comms` scopes `already_online` reuse to `name + canonical cwd`. To prevent cross-squad collisions and silent misrouting, `pi-squads` namespaces peer names (`<squad>.<role>`), keys `squad.json` by exact returned `sessionId`, and never silently adopts an unexpected `already_online` peer.

### Council Synthesis & Resolved Tradeoffs

| Topic | Codex | Claude | Pi (`pi-astra`) | AGY & Security | **Adopted Decision** |
|---|---|---|---|---|---|
| **v0.1 instruction injection** | Kickoff `comms_message`; defer CLI hooks | File-pointer kickoff (`members/<role>.md`); defer hooks to v0.2 | Kickoff `comms_message`; defer CLI hooks | File-pointer kickoff; never inline prompt in argv | **File-pointer kickoff via `comms_message`** (unanimous; zero persona plumbing in `pi-comms`) |
| **Who executes spawn/wake/stop** | Boss session's `pi-comms` tools | Boss session via `pi-squads` skills + pure file CLI | Live leader invokes `pi-comms` tools | Boss session's `pi-comms` adapter | **Boss session executes all `pi-comms` tool calls**; `pi-squads` manages files, manifests & skills |
| **Symmetric spawning (`Pi→Pi`, `AGY→AGY`)** | Needed in `pi-comms` (`comms_manage`) for mixed squads | Priority #1 in `pi-comms` (`comms_spawn`) | Defer from v0.1; support cross-runtime first | Hard prerequisite for mixed squads | **Phased:** `pi-squads` v0.1 works on `v0.5.0` (cross-runtime), then `pi-comms` `v0.6.0` adds symmetric `comms_peer` + MCP `structuredContent` |
| **Formations in v0.1** | Keep `formations/*.yaml` | Cut for v0.1; ad-hoc list first | Keep `formations/*.yaml` | Cut YAML; optional tiny JSON presets | **Ad-hoc expert list is primary**; optional lightweight `formations/<name>.json` presets (zero YAML parser needed in v0.1) |
| **Where live squads live** | Workspace-bound with canonical `cwd` | Project `<workspace>/.squads/` | Canonical workspace bindings | Workspace-bound, keyed by UUID | **Private `~/.pi-squads/workspaces/<slug>-<hash>/<squad>/`** linked to canonical `cwd` — avoids polluting Git repos or cloud-synced folders (SharePoint/Dropbox/OneDrive) |

---

## 2. System Topology

```mermaid
flowchart TD
  User["Human Captain"] --> Boss["Boss Session (Pi or Antigravity)"]

  subgraph SquadsRepo["pi-squads Repo (Separate Repo — Persona & Squad Layer)"]
    Skills["Thin Skill Packs (Pi skill + AGY plugin skill)"]
    StateCLI["Pure State/Brief Helper CLI (reads/writes files only)"]
    Catalog["Global Experts Catalog (~/.pi-squads/experts/*.md)"]
    WorkspaceSquad["Private Squad Dir (~/.pi-squads/workspaces/<id>/<name>/squad.json, CHARTER.md, log.md, members/*.md, artifacts/)"]
    Skills --> StateCLI
    StateCLI --> Catalog
    StateCLI --> WorkspaceSquad
  end

  subgraph CommsRepo["pi-comms Repo (Substrate — Transport, Consent & Launchers)"]
    Adapter["Session-Bound Adapter (Pi extension / AGY MCP)"]
    Launchers["Shared Peer Launchers (Pi & AGY visible terminals)"]
    Broker["Local Broker (exact-ID routing, pair consent, offline mailbox)"]
    Adapter --> Launchers
    Adapter --> Broker
  end

  Boss -->|"1. Prepare manifest & member briefs"| Skills
  Boss -->|"2. Spawn / wake / stop / message (auto-approves fresh spawns)"| Adapter
  Launchers -->|"Opens visible terminals"| Experts["Squad Experts (Pi and/or AGY sessions)"]
  Experts <-->|"Approved comms_message / comms_ask"| Broker
  Experts -->|"Reads brief & charter directly"| WorkspaceSquad
```

**Ownership boundary (strict):**
- **`pi-comms` owns:** broker, exact-session identity, pair consent (`decidePair`), durable offline mailbox, visible terminal spawning/waking/stopping, and safe cross-platform launch flags. It **never** knows what an expert, formation, charter, or squad is.
- **`pi-squads` owns:** expert definitions (`experts/*.md`), optional formation presets (`formations/*.json`), squad manifests (`squad.json`), shared squad memory (`CHARTER.md`), rendered member briefs (`members/<role>.md`), and the squad workflow skills (`assemble`, `status`, `park`, `regroup`, `swap`). It **never** touches broker sockets, pair approvals, or terminal spawning directly.

---

## 3. `pi-comms` Contract & Minimal `v0.6.0` Additions

`pi-comms` `v0.5.0` (`feat/visible-peer-launchers` @ `85b7182`) is ready to ship as-is without blocking on `pi-squads`.

To unlock full mixed-runtime squads (`Pi→Pi`, `AGY→AGY`, `Pi→AGY`, `AGY→Pi`) and clean machine-readable results for `pi-squads` and any future organizer, `pi-comms` **`v0.6.0`** needs only **three small, persona-agnostic additions**:

1. **Unified symmetric window manager (`comms_windows` — shipped in `v0.6.0`, extended with lineage in `v0.6.1`):**
   - One unified lifecycle tool on **both** Pi and Antigravity (`comms_windows`), plus unified `pi-comms windows` / `pi-comms cleanup` CLI and `/comms windows` in Pi:
     ```ts
     comms_windows({
       action: "spawn" | "list" | "wake" | "stop" | "takeover" | "cleanup",
       runtime?: "pi" | "agy", // optional: spawn defaults to caller's runtime; others auto-resolve
       scope?: "mine" | "all", // for list: agents default to "mine"; "all" is read-only discovery
       name?: string,
       target?: string,
       targets?: string[],     // for takeover (e.g., all seats of a squad)
       fromOwner?: string,     // for takeover (move all children of an old/other Main)
       mode?: "scan" | "close_orphans" | "takeover_orphans" | "prune_only",
       all?: boolean,
       cwd?: string,
       model?: string,
       fresh?: boolean,
       askPermissions?: boolean, // AGY only; saved on lineage node and preserved on wake
       timeoutSeconds?: number,
     })
     ```
   - **Lineage-based authority & ownership-implies-approval (`v0.6.1`):**
     - Persistent `<stateDir>/lineage.json` records `parentId`, `permissionMode`, and explicit `revokedParents` across both Pi and Antigravity.
     - Agent calls stay strictly inside the caller's own lineage (`spawn` dedup, default `list`, `wake`, `stop`, and `stop all: true`), preventing cross-squad collisions.
     - Ownership implies remembered chat approval (on `spawn`, `takeover`, and seamless `/clear` / `/new` carry-over), except when the human explicitly revoked that pair.
     - Crossing a lineage boundary (`takeover` or mutating `cleanup`) always requires a host-enforced native human final-approval prompt (Pi `ctx.ui.select` cancel-first dialog; Antigravity `PreToolUse` `force_ask`).
     - Antigravity hooks ignore child subagents (`rootConversationId !== conversationId`) so spawning helper subagents never hijacks or fences the root chat.

2. **Structured MCP output (`structuredContent`):**
   - Update [mcp.ts](file:///Users/davidus-tranus/Github/pi-comms/src/adapters/antigravity/mcp.ts#L510-L517) so lifecycle and messaging tools return typed `structuredContent` alongside human-readable `content` text:
     ```json
     {
       "ok": true,
       "action": "spawned",
       "runtime": "pi",
       "peer": { "id": "<uuid>", "name": "checkout-v2.backend", "cwd": "/abs/path" },
       "autoApproved": true
     }
     ```
   - Eliminates fragile prose parsing when an AGY boss writes `squad.json`.

3. **Optional `organizer-api:v2` (Pi-side convenience, deferrable):**
   - If a Pi extension needs programmatic spawning later, expose `managePeer` (which runs inside `pi-comms` and reuses existing fresh-spawn auto-approve) — **never** expose raw `approve(peerId)` or arbitrary pair-creation APIs.

### Explicit Non-Goals & Security Guardrails in `pi-comms`
- **No** persona schemas, prompt templates, or squad registries in `pi-comms`.
- **No** raw `extraArgs` passthrough on spawn tools (prevents flag smuggling and Windows `.cmd` injection).
- **No** inline prompt text in CLI argv (if system-prompt passthrough is ever added in v0.7+, it must be file-path-only and persisted on the managed peer record so `wake` re-applies it).
- **No** transitive/sibling approvals in v0.1 (`boss ↔ child` does not grant `child-1 ↔ child-2`; coordinate through the boss until intra-squad mesh consent is explicitly designed).

### Platform Capability Matrix (Single Source of Truth — Pi vs Antigravity)

> **Design invariant for all future features:** **Chat-first is the universal contract; Pi's floating modal is an extra cockpit on top.** Every new capability MUST work cleanly via Main in plain English (using `comms_windows` + `pi-squads` CLI) so Antigravity users are never locked out.

| Dimension | Pi (`pi`) | Antigravity (`agy`) | Developer / UX Contract |
| --- | --- | --- | --- |
| **Captain's View UI** | Interactive floating modal (`/squads`: tabs `1–4`, search, arrow keys, `c` cleanup hotkey, Cancel-first pickers) | Static plain-English snapshot card printed in chat (`/pi-squads:squads`) | Never reference Pi-only keys (`c`, arrow keys) in Antigravity skills or prompts; AGY Main acts as the interactive UI by offering 2–4 plain-English next steps after every snapshot. |
| **Human confirmation on `takeover` & mutating `cleanup`** | Host-enforced Cancel-first `ctx.ui.select` inside `pi-comms` Pi extension | Host-enforced native tool prompt via `PreToolUse` returning `{"decision":"force_ask"}` | Agents preview what will change in 1 plain-English sentence, then call the tool directly — never ask for separate chat consent before triggering the host prompt. |
| **Connection opt-in** | Automatic on session start | Opt-in per manually opened chat (`/pi-comms:comms-connect`); spawned AGY teammates auto-connect | AGY skills check `comms_status` first and guide unconnected manual chats to `/pi-comms:comms-connect`. |
| **Message delivery timing** | Can deliver / steer live mid-turn | Queues incoming peer mail until current turn ends (`Stop` hook) | AGY Main must finish its turn after async dispatch so queued replies arrive; set timing expectations with the user rather than polling or resending. |
| **Session reset (`/new` vs `/clear`)** | Pi tears down & reloads extension runtime on `/new`, passing `event.reason === "new"` and `event.previousSessionFile` | Antigravity fires `SessionStart` with new `conversationId` (`rootConversationId === conversationId`; subagents ignored) | Both silently carry direct children and non-revoked approvals forward while clearing Main's own conversation memory; Pi reads `previousSessionFile`'s JSONL header so reload never loses the old ID. |
| **Minimum version contract** | `pi-squads` requires `pi-comms >= 0.6.1` | Same (`pi-comms >= 0.6.1` CLI & AGY plugin) | `pi-squads doctor` and `queryCommsWindows` detect older CLIs (e.g., pre-0.6.0 `unexpected argument "windows"`) and show detected/required versions + exact upgrade commands instead of raw errors. |

---

## 4. `pi-squads` v0.1 Specification (Greenfield Repo)

### 4.1 Directory Layout

**Private global home (`~/.pi-squads/` — default; keeps Git repos & SharePoint mirrors clean):**
```text
~/.pi-squads/
├── experts/                              # Reusable expert roles (global catalog)
│   ├── backend-engineer.md
│   ├── product-designer.md
│   ├── devops-engineer.md
│   └── product-marketer.md
├── formations/                           # Optional lightweight JSON team presets
│   ├── backend-ship.json
│   └── product-design.json
└── workspaces/
    └── <folder-name>-<short-hash>/       # Auto-matched to canonical working folder (cwd)
        ├── experts/                      # Optional workspace-specific expert overrides
        ├── formations/                   # Optional workspace-specific formation presets
        └── squads/
            └── <squad-name>/
                ├── squad.json            # Rehydration manifest (workspace cwd + exact peerId UUIDs)
                ├── CHARTER.md            # ONLY Main writes; everyone reads (north star, decisions, links)
                ├── log.md                # Append-only dated bulletin board (never rewrite past lines)
                ├── members/              # Each expert writes ONLY to their own file (all can read)
                │   ├── backend.md        # Rendered role contract + Backend's running notes
                │   └── designer.md       # Rendered role contract + Designer's running notes
                └── artifacts/            # Shared working deliverables (specs, audits, diagrams, plans)
```

*Resolution order for an expert ID:* `~/.pi-squads/workspaces/<ws>/experts/<id>.md` → `~/.pi-squads/experts/<id>.md` → bundled starter catalog inside `pi-squads`. *(Optional `--local` workspace storage may be added later as an explicit opt-in, never the default.)*

### 4.2 File Formats (Low-Hanging Fruit v0.1)

**Expert file (`experts/<id>.md`)** — crisp operating contract (no biography/cosplay):
```markdown
---
id: backend-engineer
title: Backend Engineer
runtime: pi
model: ""
refs:
  - docs/architecture.md
---
Own API contracts, data integrity, failure modes, and verification.
Inspect existing code before proposing changes. Return concrete diffs or
file-cited findings. Ask before expanding scope or altering public contracts.
```
*(Progressive additive fields for later: `effort`, `mode`, `askPermissions`, `skills`, `mcp`, `memoryDir`.)*

**Optional Formation preset (`formations/backend-ship.json`):**
```json
{
  "name": "backend-ship",
  "description": "Backend implementation, infra, and independent review",
  "seats": [
    { "role": "backend", "expert": "backend-engineer", "runtime": "pi" },
    { "role": "devops", "expert": "devops-engineer", "runtime": "pi" },
    { "role": "reviewer", "expert": "security-reviewer", "runtime": "agy" }
  ]
}
```

**Squad Manifest (`~/.pi-squads/workspaces/<ws>/<squad-name>/squad.json`):**
```json
{
  "schema": 1,
  "name": "checkout-v2",
  "workspace": "/abs/path/to/repo",
  "squadDir": "/Users/.../.pi-squads/workspaces/my-app-9f3c/checkout-v2",
  "status": "active",
  "topology": "hub-spoke",
  "createdAt": "2026-12-12T12:00:00Z",
  "charter": "/Users/.../.pi-squads/workspaces/my-app-9f3c/checkout-v2/CHARTER.md",
  "log": "/Users/.../.pi-squads/workspaces/my-app-9f3c/checkout-v2/log.md",
  "artifactsDir": "/Users/.../.pi-squads/workspaces/my-app-9f3c/checkout-v2/artifacts",
  "seats": [
    {
      "role": "backend",
      "expert": "backend-engineer",
      "runtime": "pi",
      "peerName": "checkout-v2.backend",
      "peerId": "<exact-uuid-returned-by-pi-comms>",
      "cwd": "/abs/path/to/repo",
      "briefPath": "/Users/.../.pi-squads/workspaces/my-app-9f3c/checkout-v2/members/backend.md",
      "kickoffMessageId": "<outgoing-msg-id>",
      "state": "active"
    }
  ]
}
```

### 4.3 Core Lifecycle Verbs (Identical UX in Pi and Antigravity)

Delivered as a thin **state/brief CLI** (`pi-squads`) plus matching **skill packs** for Pi (`/squad-*` or natural language) and Antigravity (`/pi-squads:*`):

1. **`assemble <squad> <experts... | --formation <name>>`**
   - Pure helper resolves experts, creates `CHARTER.md`, `log.md`, `artifacts/`, and `members/<role>.md` under `~/.pi-squads/workspaces/<ws>/<squad>/`, and emits exact launch specs with namespaced peer names (`<squad>.<role>`).
   - Boss invokes `pi-comms` spawn for each seat (preserving fresh-spawn auto-approval).
   - If a spawn returns `already_online` unexpectedly, **pause and confirm** with the human before adopting or re-spawning with `fresh: true`.
   - Record each exact returned `peerId` in `squad.json`.
   - Boss sends each seat a short kickoff `comms_message` (~40 tokens) with the absolute paths to `members/<role>.md` and `CHARTER.md`:
     > *"You are `backend` in squad `checkout-v2`. Read `<briefPath>` and `<charterPath>` now (and re-read them after any compaction or wake). Reply with a 1-line ack confirming your remit."*
   - Wait for acks (distinguishing *terminal open* vs *brief delivered* vs *expert ready*).

2. **`status <squad>`**
   - Reads `squad.json` and reconciles each seat's exact `peerId` against `comms_peers` / `list` (never trusting `squad.json` alone as runtime truth).

3. **`park <squad>` → `receipts <squad> --op park ...`**
   - Plans which bound seats need stopping (reconciling live windows and excluding seats shared with other non-retired squads), stops each seat by exact `peerId`, and commits `parked` strictly from verified receipts.

4. **`regroup <squad>` → `receipts <squad> --op regroup ...`**
   - Plans which seats need waking (including any seat manually closed since last session), wakes by exact `peerId`, confirms via `receipts`, and sends each woken seat a 1-line charter/brief re-read pointer with the current focus.

5. **`swap <squad> <role> [<new-expert>]` (and `add <squad> <role> <expert>`)**
   - Parks/retires the old seat (`state: "retired"`), spawns a fresh peer (`fresh: true` or new role name), updates `squad.json`, and points the new peer at `members/<role>.md` + `CHARTER.md`. The squad retains its memory even when a single session is replaced.

---

## 5. Phased Cross-Repo Execution Plan

| Phase | Repo | Scope | Exit Evidence |
|---|---|---|---|
| **Phase 0** | `pi-comms` | Push `feat/visible-peer-launchers`, pass CI, merge & ship **`v0.5.0`** | **Done** (`PR #50`) |
| **Phase 1** | `pi-squads` | Scaffold `pi-squads`, commit `docs/ARCHITECTURE.md`, build v0.1 pure file/manifest CLI + starter experts + Pi & AGY skills | **Done** |
| **Phase 2** | `pi-comms` | **`v0.6.0`**: unified `comms_windows` (`Pi↔Pi`, `AGY↔AGY`, `Pi↔AGY`), `pi-comms` CLI, `/comms windows`, runtime badges, MCP `structuredContent` | **Done** (`PR #51`) |
| **Phase 3** | `pi-squads` | Captain's 4-tab front door (`/squads` floating Pi modal, `/pi-squads:squads`, terminal TUI), Guide & Glossary, custom experts, wired to `comms_windows` | **Done** |
| **Phase 3.5** | `pi-comms` + `pi-squads` | **`v0.6.1`**: lineage-based squad segregation, ownership-implies-approval, zero-nag `/clear` & `/new` carry-over, Main-guided & `/squads` **Take over** + **Clean up** (with native final approval), and Antigravity subagent hook fix | **Done** (`PR #52`, published `0.6.1`) |
| **Phase 4 (`v0.2a`)** | `pi-squads` (zero `pi-comms` changes) | **Continuity & Trust First:** Project Identity vs. Checkout Identity (`--git-common-dir`), shared cross-checkout peer-claim lock, unified Work + Window reconciler, frozen `members/<role>.brief.md` vs. writable notebook, mid-life `checkpoint`, work-aware idempotent `finish` / `finish-confirm`, and Part 5 per-project memory (zero-resurrection Loose Ends + opt-in Lessons) | **Done** (`6708707`, 3-for-3 council GREEN) |
| **Phase 5 (`v0.2b`)** | `pi-squads` (zero `pi-comms` changes) | **Richer Specialist Roster (Part 3):** House Playbook (`MUST` + Defaults + pre-launch conflict surfacing), structured partial Project Overrides (`add`/`replace` on fixed keys, shared across linked worktrees), flat `pickMe` selection index, retired-specialist fallback suppression, custom Team Presets with stop-on-retired launch guard, separate app/model launch priority + cross-app model drop, copied on-demand deeper guides, expanded `doctor` catalog checks | **Implemented & verified locally** |

---

## 5.5 `v0.2a` Continuity & Trust Architecture (Zero Changes to `pi-comms`)

1. **Project Identity vs. Checkout Identity (`src/paths.mjs`):**
   - **Checkout Identity** (`~/.pi-squads/workspaces/<checkoutKey>/squads/<squadName>`) stays anchored strictly to the canonical working directory (`cwd`) so live squads and windows never jump folders.
   - **Project Identity** (`~/.pi-squads/projects/<projectKey>/memory/memory.json`) resolves via `git rev-parse --path-format=absolute --git-common-dir` (or canonical path fallback for non-Git folders), plus an explicit `project-links.json` map updated by `pi-squads memory reconnect <projectKey>` if a folder moves. Linked Git worktrees share one Project Memory while tagging cross-checkout evidence (`checkout`, `branch`, `commit`, `dirty`, `fromOtherCheckout`).
2. **Shared Cross-Checkout Window Reservation (`src/locks.mjs`, `src/squad-store.mjs`):**
   - Before binding any seat UUID, `pi-squads` acquires `~/.pi-squads/.locks/peer-claims` and scans **all non-retired squads across all checkouts** (both `active` and `parked`), guaranteeing two squads cannot race to bind the same live window.
   - `park`, `finish`, and `retire` exclude any peer UUID still referenced by another non-retired squad before emitting stop lists.
3. **Unified Work + Window Reconciliation (`reconcileSquadStatus` in `src/squad-store.mjs`):**
   - One pure reconciler feeds `pi-squads status`, `pi-squads finish --preview`, `pi-squads admin`, and the Pi `/squads` modal.
   - Separates `workSummary` from `windowSummary` and classifies each seat honestly: `online_mine` (`idle` / `working`), `online_other`, `online_orphan`, `saved_offline`, `disconnected`, `missing`, `unknown`, `unbound`, `closed`, `retired`.
4. **Resolve Once, Freeze Once (`src/render.mjs`):**
   - `prepare` and `add` write an immutable `members/<role>.brief.md` (resolved contract) separately from the writable `members/<role>.md` notebook (`seat.briefPath` stays on `members/<role>.md` for v0.1 compatibility; `seat.frozenBriefPath` points to `members/<role>.brief.md`).
5. **Checkpoint (`pi-squads checkpoint`) & Work-Aware Finish (`finish` / `finish-confirm`):**
   - `checkpoint` writes `checkpoints/CP-*.md` with live checkout/branch/commit/dirty evidence, syncs deliberate loose ends into Project Memory, emits `replacementBriefText` (automatically consumed by subsequent `add` seats), and returns `nextAction: "continue"` (never stops windows).
   - `finish --preview` flags busy, unconfirmed, already-closed, foreign-owned, and shared seats. `finish` seals `artifacts/CLOSEOUT.md` + `closeoutId` and syncs loose ends / opt-in lessons **before** returning `seatsToStop`. `finish-confirm` transitions to read-only `finished` only when all planned stops are verified closed; partial failures hold `closeout_incomplete` so retries close only `remainingStops` without duplicating wrap-up or memory entries.
6. **Part 5 Per-Project Long-Term Memory (`src/memory.mjs`):**
   - Strictly per-project (no global general bucket).
   - **Open Loose Ends (`LE-001`):** idempotent by `sourceCandidateKey`; once `done` or `dropped`, replays skip them (`zero resurrection`).
   - **Approved Lessons (`LS-001`):** opt-in only, ranked exact-area → whole-project → recency, cleanly replaceable/retirable (`replace-lesson` / `retire-lesson`).
   - **Bounded Retrieval (`queryProjectMemory`):** wired into `prepare` (`memoryBrief`) with area counts (`openCountsByArea`, `otherAreasOpenCount`) so kickoff briefs stay compact.

---

## 6. Open Work / Deferred Hardening (Explicitly Out of v0.1)

Per *working path first, harden later*, track these for dedicated follow-up rounds only after real usage proves the need:
- **On-demand temporary squadmate pairing (`pi-comms` + `pi-squads` v2):** Instead of a permanent all-to-all mesh, the human or a squad member can ask Main to grant a temporary direct connection between two specific squadmates (`A ↔ B`) to resolve a bounded issue, and Main revokes the direct link once the issue is resolved and recorded in `CHARTER.md` (v0.1 stays hub-and-spoke through Main).
- **File-based system prompt passthrough (`pi-comms` + `pi-squads`):** Only if compaction drift hurts despite file-pointer reminders; must be file-path-only and persisted on the peer record so `wake` re-applies it.
- **Capability bindings on experts:** Per-expert `skills`, `mcp` connectors, `permissionMode`, and `effort`/`mode` overrides.
- **Persistent cross-project expert memory:** Opt-in `memoryDir` per expert (borrowing `pi-consultants`'s `.hq/` case-note pattern for standing advisors without forcing heavy office folders).
- **Starter expert library curation:** Building out tested domain experts (Product Design, Backend, DevOps, GTM/Marketing, Security Reviewer) refined from real sessions.
