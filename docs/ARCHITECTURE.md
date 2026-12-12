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

1. **Symmetric runtime spawning (`comms_peer`):**
   - Extract the Pi and AGY peer launchers out of `src/adapters/antigravity/` into a shared internal launcher module (cleaning up `pi-comms`'s own repo topology at the same time).
   - Expose one unified lifecycle tool on **both** Pi and Antigravity:
     ```ts
     comms_peer({
       runtime: "pi" | "agy",
       action: "spawn" | "wake" | "list" | "stop",
       name?: string,
       target?: string,
       all?: boolean,
       cwd?: string,
       model?: string,
       fresh?: boolean,
       askPermissions?: boolean, // AGY only; explicitly ignored/disclosed on Pi
       timeoutSeconds?: number,
     })
     ```
   - Retain `comms_agy` (Pi) and `comms_pi` (AGY) as thin backward-compatible aliases.
   - Preserve exact existing consent semantics: auto-approve (`decidePair(peerId, 'remembered')`) fires **only** inside the boss's session-bound adapter when `action === 'spawned'` (never `woken` or `already_online`).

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

3. **`park <squad>`**
   - Boss calls `pi-comms` `stop` by exact `peerId` for each active seat, optionally updates `CHARTER.md` with current decisions/open items, and sets `status: "parked"`.

4. **`regroup <squad>`**
   - Boss calls `pi-comms` `wake` by exact `peerId` for each seat (preserving transcripts and remembered pair approvals).
   - Verifies the live peer ID matches the saved seat binding; sends a 1-line charter/brief re-read pointer with the current focus.

5. **`swap <squad> <role> [<new-expert>]` (and `add <squad> <role> <expert>`)**
   - Parks/retires the old seat (`state: "retired"`), spawns a fresh peer (`fresh: true` or new role name), updates `squad.json`, and points the new peer at `members/<role>.md` + `CHARTER.md`. The squad retains its memory even when a single session is replaced.

---

## 5. Phased Cross-Repo Execution Plan

| Phase | Repo | Scope | Exit Evidence |
|---|---|---|---|
| **Phase 0** | `pi-comms` | Push `feat/visible-peer-launchers` (`85b7182`), pass CI (including `windows-latest`), merge & publish **`v0.5.0`** | Green CI on macOS/Linux/Windows + published `0.5.0` |
| **Phase 1** | `pi-squads` | Scaffold `/Users/davidus-tranus/Github/pi-squads`, commit `docs/ARCHITECTURE.md`, build v0.1 pure file/manifest CLI + starter experts + Pi & AGY skills | End-to-end manual walkthrough on `v0.5.0` (AGY boss → 2 Pi experts: `assemble` → work → `park` → `regroup` → `swap`) |
| **Phase 2** | `pi-comms` | **`v0.6.0`**: extract shared launcher core, add symmetric `comms_peer` (`Pi→Pi` & `AGY→AGY`), add MCP `structuredContent` | Mixed-runtime squad E2E (Pi boss fielding Pi+AGY squad; AGY boss fielding Pi+AGY squad) |
| **Phase 3** | `pi-squads` | Wire `pi-squads` to `comms_peer` + `structuredContent`; add `formations/*.json` presets | Mixed-runtime squad `assemble` / `park` / `regroup` verified from both Pi and AGY |

---

## 6. Open Work / Deferred Hardening (Explicitly Out of v0.1)

Per *working path first, harden later*, track these for dedicated follow-up rounds only after real usage proves the need:
- **On-demand temporary squadmate pairing (`pi-comms` + `pi-squads` v2):** Instead of a permanent all-to-all mesh, the human or a squad member can ask Main to grant a temporary direct connection between two specific squadmates (`A ↔ B`) to resolve a bounded issue, and Main revokes the direct link once the issue is resolved and recorded in `CHARTER.md` (v0.1 stays hub-and-spoke through Main).
- **File-based system prompt passthrough (`pi-comms` + `pi-squads`):** Only if compaction drift hurts despite file-pointer reminders; must be file-path-only and persisted on the peer record so `wake` re-applies it.
- **Capability bindings on experts:** Per-expert `skills`, `mcp` connectors, `permissionMode`, and `effort`/`mode` overrides.
- **Persistent cross-project expert memory:** Opt-in `memoryDir` per expert (borrowing `pi-consultants`'s `.hq/` case-note pattern for standing advisors without forcing heavy office folders).
- **Starter expert library curation:** Building out tested domain experts (Product Design, Backend, DevOps, GTM/Marketing, Security Reviewer) refined from real sessions.
