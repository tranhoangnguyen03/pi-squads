import fs from 'node:fs';
import { createExpert, resolveExpert } from '../src/experts.mjs';
import {
  buildAdminSnapshotAsync,
  GUIDE_DATA,
  renderAdminView,
  renderGuideTab,
  runCommsWindowAction,
} from '../src/admin.mjs';
import { openCaptainModal } from './captain-modal.mjs';

const SUBCOMMANDS = [
  { value: 'squads', label: 'squads', description: 'View squads, goals, and live seat status' },
  { value: 'experts', label: 'experts', description: 'Browse experts, presets, or create your own' },
  { value: 'windows', label: 'windows', description: 'View, wake, or close Pi & Antigravity windows' },
  { value: 'guide', label: 'guide', description: 'Plain-English glossary, 3-step quick start, and cheat sheet' },
];

function normalizeTab(raw) {
  const s = String(raw || '').toLowerCase();
  if (!s || s === 'squads' || s === 'list' || s === '1') return 'squads';
  if (s === 'experts' || s === 'formations' || s === '2') return 'experts';
  if (s === 'windows' || s === 'window' || s === '3') return 'windows';
  if (s === 'guide' || s === 'help' || s === 'tutorial' || s === '4') return 'guide';
  return null;
}

function runtimeTag(rt) {
  return rt === 'pi' ? '[Pi]' : rt === 'agy' ? '[Antigravity]' : '[Peer]';
}

function buildGuideReaderText() {
  const lines = ['KEY TERMS (plain English)', ''];
  for (const t of GUIDE_DATA.terms) {
    lines.push(`• ${t.term}: ${t.meaning}`);
  }
  lines.push('', 'TRY YOUR FIRST TEAM IN 3 STEPS', '');
  GUIDE_DATA.quickStart.forEach((step, idx) => {
    lines.push(`${idx + 1}. ${step}`);
  });
  lines.push('', 'WHAT YOU CAN DO & HOW', '');
  for (const row of GUIDE_DATA.cheatSheet) {
    lines.push(`• ${row.goal}`);
    lines.push(`    Say: ${row.say}   (${row.shortcut})`);
  }
  return lines.join('\n');
}

function buildSquadDetailText(sq) {
  const activeSeats = sq.seats.filter((s) => s.state !== 'retired');
  const retiredSeats = sq.seats.filter((s) => s.state === 'retired');
  const lines = [
    `Status:  ${sq.status}`,
    `Project: ${sq.workspace}`,
    ...(sq.goal ? [`Goal:    ${sq.goal}`] : []),
    '',
    'SEATS',
  ];
  if (activeSeats.length === 0) {
    lines.push('  (no active seats)');
  } else {
    for (const s of activeSeats) {
      const stateIcon =
        s.liveStatus === 'online' ? '● Online' : s.liveStatus === 'unknown' ? '? Unknown' : s.peerId ? '○ Saved offline' : '· Not opened yet';
      lines.push(`  • ${s.role} ${runtimeTag(s.runtime)} · ${stateIcon} · ${s.expert}`);
    }
  }
  if (retiredSeats.length > 0) {
    lines.push('', `RETIRED (${retiredSeats.length})`);
    for (const s of retiredSeats) {
      lines.push(`  • ${s.role} (${s.expert})`);
    }
  }
  if (sq.charter && fs.existsSync(sq.charter)) {
    try {
      const charterPreview = fs.readFileSync(sq.charter, 'utf8').trim();
      if (charterPreview) {
        lines.push('', 'SHARED GOAL & DECISIONS', charterPreview);
      }
    } catch {
      // Ignore unreadable charter preview
    }
  }
  lines.push(
    '',
    'NEXT ACTIONS (say to Main)',
    `  • "Regroup ${sq.name} — today we are working on ..."`,
    `  • "Park ${sq.name}"`,
  );
  return lines.join('\n');
}

function isAbortError(err) {
  if (!err) return false;
  return err.name === 'AbortError' || err.code === 'ABORT_ERR' || err.message === 'Cancelled.';
}

async function runModalSession(modal, { cwd, initialTab, initialAll }) {
  let tab = initialTab || 'squads';
  let showAllProjects = Boolean(initialAll);
  let snapshot;
  try {
    snapshot = await modal.busy(tab, "Loading Captain's View…", (signal) =>
      buildAdminSnapshotAsync({ cwd, all: showAllProjects, signal }),
    );
  } catch (err) {
    if (modal.disposed || isAbortError(err)) return;
    throw err;
  }

  const refresh = async (activeTab, label = 'Refreshing…', nextAll = showAllProjects) => {
    if (modal.disposed) return false;
    try {
      const fresh = await modal.busy(activeTab, label, (signal) =>
        buildAdminSnapshotAsync({ cwd, all: nextAll, signal }),
      );
      if (modal.disposed) return false;
      snapshot = fresh;
      showAllProjects = nextAll;
      return true;
    } catch (err) {
      if (modal.disposed) return false;
      modal.setNotice(isAbortError(err) ? 'Refresh cancelled.' : err instanceof Error ? err.message : String(err), 'warning');
      return false;
    }
  };

  while (!modal.disposed) {
    if (tab === 'guide') {
      const res = await modal.showReader({
        tab: 'guide',
        subtitle: 'Plain-English definitions, 3-step quick start, and everyday phrases',
        text: buildGuideReaderText(),
        allowTabSwitch: true,
        escLabel: 'Close',
      });
      if (res.type === 'tab') {
        tab = res.tab;
        modal.clearNotice();
        continue;
      }
      return;
    }

    if (tab === 'squads') {
      const items = snapshot.squads.map((sq) => {
        const active = sq.seats.filter((s) => s.state !== 'retired');
        const online = active.filter((s) => s.liveStatus === 'online').length;
        const unknown = active.some((s) => s.liveStatus === 'unknown');
        const countLabel = unknown ? `${active.length} seats · status unknown` : `${online}/${active.length} online`;
        const dot = sq.status === 'active' || online > 0 ? '●' : '○';
        return {
          id: `squad:${sq.squadDir}`,
          kind: 'squad',
          squad: sq,
          badge: dot,
          badgeTone: sq.status === 'active' || online > 0 ? 'success' : 'muted',
          label: `${sq.name} (${sq.status} · ${countLabel})`,
          detail: showAllProjects ? sq.workspace : sq.goal || '',
        };
      });

      const subtitle =
        items.length === 0
          ? `${showAllProjects ? 'All projects' : `Project: ${snapshot.projectName}`} · Say to Main: "Assemble a squad called demo with Designer and Backend"`
          : showAllProjects
            ? `Scope: All projects (${items.length} squads)`
            : `Project: ${snapshot.projectName} (${items.length} squads)`;

      const res = await modal.selectView({
        tab: 'squads',
        viewKey: `squads:${showAllProjects ? 'all' : 'cwd'}`,
        subtitle,
        items,
        allowSearch: items.length > 0,
        allowTabSwitch: true,
        allowRefresh: true,
        allowToggleAll: true,
      });

      if (res.type === 'tab') {
        tab = res.tab;
        modal.clearNotice();
        continue;
      }
      if (res.type === 'refresh') {
        if (await refresh('squads', 'Refreshing squads and live windows…')) {
          modal.setNotice('Refreshed squads and live window status.');
        }
        continue;
      }
      if (res.type === 'toggleAll') {
        const nextAll = !showAllProjects;
        if (await refresh('squads', nextAll ? 'Loading squads across all projects…' : 'Loading current project squads…', nextAll)) {
          modal.setNotice(showAllProjects ? 'Showing squads across all projects.' : `Showing squads in ${snapshot.projectName}.`);
        }
        continue;
      }
      if (res.type === 'select' && res.item?.squad) {
        const sq = res.item.squad;
        modal.clearNotice();
        await modal.showReader({
          tab: 'squads',
          breadcrumb: `Squads › ${sq.name}`,
          subtitle: `${sq.status} · ${sq.workspace}`,
          text: buildSquadDetailText(sq),
          actions: [{ id: 'back', label: 'Back' }],
          allowTabSwitch: false,
        });
        continue;
      }
      return;
    }

    if (tab === 'experts') {
      const items = [
        {
          id: 'action:create-expert',
          kind: 'create',
          badge: '+',
          badgeTone: 'accent',
          label: 'Create a new custom expert',
          detail: 'Save a reusable specialist profile',
        },
        ...snapshot.experts.map((exp) => ({
          id: `expert:${exp.id}`,
          kind: 'expert',
          expert: exp,
          badge: runtimeTag(exp.runtime),
          badgeTone: exp.runtime === 'pi' ? 'accent' : 'success',
          label: exp.id,
          detail: `${exp.summary || exp.title}${exp.source !== 'bundled' ? ` (${exp.source})` : ''}`,
        })),
        ...snapshot.formations.map((f) => ({
          id: `formation:${f.name}`,
          kind: 'formation',
          formation: f,
          badge: '[Preset]',
          badgeTone: 'warning',
          label: f.name,
          detail: f.seats.map((s) => s.role).join(' + '),
        })),
      ];

      const res = await modal.selectView({
        tab: 'experts',
        viewKey: 'experts',
        subtitle: `${snapshot.experts.length} specialists · ${snapshot.formations.length} ready-made presets`,
        items,
        allowSearch: true,
        allowTabSwitch: true,
        allowRefresh: true,
      });

      if (res.type === 'tab') {
        tab = res.tab;
        modal.clearNotice();
        continue;
      }
      if (res.type === 'refresh') {
        if (await refresh('experts', 'Refreshing experts & presets…')) {
          modal.setNotice('Refreshed experts & presets.');
        }
        continue;
      }
      if (res.type === 'select') {
        if (res.item.kind === 'create') {
          const id = await modal.promptInput({
            tab: 'experts',
            breadcrumb: 'Experts › New Expert (1/4)',
            label: 'Expert ID (lowercase slug)',
            placeholder: 'Example: data-analyst',
            submitLabel: 'Next',
          });
          if (id === undefined) continue;
          const title = await modal.promptInput({
            tab: 'experts',
            breadcrumb: 'Experts › New Expert (2/4)',
            label: 'Display title',
            placeholder: 'Example: Data Analyst',
            submitLabel: 'Next',
          });
          if (title === undefined) continue;
          const appPick = await modal.selectView({
            tab: 'experts',
            viewKey: 'create-expert-runtime',
            breadcrumb: 'Experts › New Expert (3/4)',
            subtitle: 'Choose the default app for this specialist',
            items: [
              { id: 'pi', badge: '[Pi]', badgeTone: 'accent', label: 'Pi', detail: 'Opens in a Pi window by default' },
              { id: 'agy', badge: '[Antigravity]', badgeTone: 'success', label: 'Antigravity', detail: 'Opens in an Antigravity window by default' },
            ],
            allowSearch: false,
            allowTabSwitch: false,
            escLabel: 'Cancel',
          });
          if (appPick.type !== 'select') continue;
          const summary = await modal.promptInput({
            tab: 'experts',
            breadcrumb: 'Experts › New Expert (4/4)',
            label: 'Short 1-line summary of what they own (optional)',
            placeholder: 'Press Enter to save (blank is fine), or Esc to cancel',
            optional: true,
            submitLabel: 'Save',
          });
          if (summary === undefined) continue;
          try {
            const created = createExpert({
              cwd,
              id,
              title,
              runtime: appPick.item.id,
              summary,
            });
            await refresh('experts', 'Updating expert catalog…');
            modal.setNotice(`Created custom expert "${created.id}" (${created.title}).`, 'success');
          } catch (err) {
            modal.setNotice(err instanceof Error ? err.message : String(err), 'error');
          }
          continue;
        }
        if (res.item.kind === 'expert') {
          const full = resolveExpert(cwd, res.item.expert.id);
          const body = [
            `Title:   ${full.title}`,
            `App:     ${full.runtime === 'pi' ? 'Pi' : 'Antigravity'}`,
            `Source:  ${full.source}`,
            ...(full.summary ? [`Summary: ${full.summary}`] : []),
            '',
            'OPERATING INSTRUCTIONS',
            full.body,
          ].join('\n');
          modal.clearNotice();
          await modal.showReader({
            tab: 'experts',
            breadcrumb: `Experts › ${full.title}`,
            subtitle: `Say to Main: "Add ${full.id} to my squad"`,
            text: body,
            actions: [{ id: 'back', label: 'Back' }],
            allowTabSwitch: false,
          });
          continue;
        }
        if (res.item.kind === 'formation') {
          const f = res.item.formation;
          const body = [
            f.description || '',
            '',
            'SEATS IN THIS PRESET',
            ...f.seats.map((s) => `  • ${s.role} → ${s.expert} ${runtimeTag(s.runtime || 'pi')}`),
            '',
            `Say to Main: "Assemble a squad using the ${f.name} preset"`,
          ].join('\n');
          modal.clearNotice();
          await modal.showReader({
            tab: 'experts',
            breadcrumb: `Presets › ${f.name}`,
            subtitle: `${f.seats.length} seats`,
            text: body,
            actions: [{ id: 'back', label: 'Back' }],
            allowTabSwitch: false,
          });
          continue;
        }
      }
      return;
    }

    if (tab === 'windows') {
      const winErr = !snapshot.windows.available
        ? 'pi-comms was not found on this machine yet. Install pi-comms (>= 0.6.0).'
        : snapshot.windows.error
          ? `Could not read live windows: ${snapshot.windows.error}`
          : '';

      if (winErr) {
        modal.setNotice(winErr, 'warning');
      }

      const items = snapshot.windows.items.map((w) => {
        const stateText =
          w.status === 'online'
            ? w.managed
              ? '● Online'
              : '● External'
            : w.managed
              ? '○ Disconnected (managed)'
              : '○ Saved offline';
        const owner = w.squad ? `Squad: ${w.squad}` : 'Solo';
        return {
          id: `win:${w.id}`,
          kind: 'window',
          win: w,
          badge: runtimeTag(w.runtime),
          badgeTone: w.runtime === 'pi' ? 'accent' : 'success',
          label: `${w.name || w.id.slice(0, 8)} · ${stateText}`,
          detail: `${owner}${w.cwd ? ` · ${w.cwd}` : ''} · ${w.id.slice(0, 8)}`,
        };
      });

      const onlineCount = snapshot.windows.items.filter((w) => w.status === 'online').length;
      const offlineCount = snapshot.windows.items.length - onlineCount;
      const subtitle = winErr
        ? 'Press r to retry'
        : `${onlineCount} open now · ${offlineCount} saved offline · Press Enter on a window to wake or close`;

      const res = await modal.selectView({
        tab: 'windows',
        viewKey: 'windows',
        subtitle,
        items,
        allowSearch: items.length > 0,
        allowTabSwitch: true,
        allowRefresh: true,
      });

      if (res.type === 'tab') {
        tab = res.tab;
        modal.clearNotice();
        continue;
      }
      if (res.type === 'refresh') {
        if (await refresh('windows', 'Refreshing live windows…')) {
          modal.setNotice('Refreshed live windows.');
        }
        continue;
      }
      if (res.type === 'select' && res.item?.win) {
        const w = res.item.win;
        const label = w.name || w.id.slice(0, 8);
        const actions = [];
        if (w.status !== 'online') {
          if (w.managed) actions.push({ id: 'stop', label: 'Close window' });
          actions.push({ id: 'wake', label: 'Wake window' });
        } else if (w.managed) {
          actions.push({ id: 'stop', label: 'Close window' });
        }
        actions.push({ id: 'back', label: 'Back' });

        const infoText = [
          `Name:    ${label}`,
          `App:     ${w.runtime === 'pi' ? 'Pi' : 'Antigravity'}`,
          `Status:  ${w.status === 'online' ? (w.managed ? 'Online (managed window)' : 'Online (external window — close directly in its terminal)') : w.managed ? 'Disconnected / starting (managed)' : 'Saved offline (reopen with memory intact)'}`,
          `Team:    ${w.squad ? `Squad "${w.squad}" (seat: ${w.role})` : 'Solo teammate'}`,
          ...(w.cwd ? [`Folder:  ${w.cwd}`] : []),
          `ID:      ${w.id}`,
        ].join('\n');

        modal.clearNotice();
        const detailRes = await modal.showReader({
          tab: 'windows',
          breadcrumb: `Windows › ${label}`,
          subtitle: `${runtimeTag(w.runtime)} · ${w.status}`,
          text: infoText,
          actions,
          allowTabSwitch: false,
        });

        if (detailRes.type === 'action' && detailRes.actionId === 'wake') {
          try {
            await modal.busy('windows', `Waking ${label} (${w.runtime === 'pi' ? 'Pi' : 'Antigravity'})…`, (signal) =>
              runCommsWindowAction('wake', w.id, w.runtime, process.env, signal),
            );
            await refresh('windows', 'Refreshing live windows…');
            modal.setNotice(`Woke ${label} (${w.runtime === 'pi' ? 'Pi' : 'Antigravity'}).`, 'success');
          } catch (err) {
            modal.setNotice(err instanceof Error ? err.message : String(err), 'error');
          }
        } else if (detailRes.type === 'action' && detailRes.actionId === 'stop') {
          const ok = await modal.promptConfirm({
            tab: 'windows',
            breadcrumb: `Windows › Close ${label}`,
            message: `Close the ${w.runtime === 'pi' ? 'Pi' : 'Antigravity'} window "${label}"?\n\nIts conversation history stays saved so you can wake it later.`,
            confirmLabel: 'Close window',
          });
          if (ok) {
            try {
              await modal.busy('windows', `Closing ${label}…`, (signal) =>
                runCommsWindowAction('stop', w.id, w.runtime, process.env, signal),
              );
              await refresh('windows', 'Refreshing live windows…');
              modal.setNotice(`Closed ${label}.`, 'success');
            } catch (err) {
              modal.setNotice(err instanceof Error ? err.message : String(err), 'error');
            }
          }
        }
        continue;
      }
      return;
    }

    return;
  }
}

async function runFallbackSelect(args, ctx) {
  const cwd = ctx.cwd || process.cwd();
  const rawTokens = args.trim().split(/\s+/).filter(Boolean);
  const showAllProjects = rawTokens.includes('--all');
  const positionalTokens = rawTokens.filter((t) => t !== '--all');
  const arg = (positionalTokens[0] || '').toLowerCase();

  if (arg === 'guide' || arg === 'help' || arg === 'tutorial' || arg === '4') {
    ctx.ui?.notify?.(renderGuideTab(null), 'info');
    return;
  }

  const snapshot = await buildAdminSnapshotAsync({ cwd, all: showAllProjects });
  if (!ctx.hasUI || typeof ctx.ui?.select !== 'function') {
    ctx.ui?.notify?.(renderAdminView(snapshot, arg || 'squads'), 'info');
    return;
  }

  let tab = arg ? normalizeTab(arg) : null;
  if (arg && !tab) {
    ctx.ui?.notify?.(`Unknown /squads tab "${arg}". Try: /squads squads | experts | windows | guide`, 'warning');
    return;
  }
  if (!tab) {
    const picked = await ctx.ui.select("Captain's View — choose a tab", [
      `1. Squads (${snapshot.squads.length})`,
      `2. Experts & Presets (${snapshot.experts.length} experts, ${snapshot.formations.length} presets)`,
      `3. Live Windows (${snapshot.windows.items.filter((w) => w.status === 'online').length} open, ${snapshot.windows.items.filter((w) => w.status !== 'online').length} offline)`,
      '4. Guide & Glossary (plain-English definitions & quick start)',
    ]);
    if (!picked) return;
    if (picked.startsWith('1.')) tab = 'squads';
    else if (picked.startsWith('2.')) tab = 'experts';
    else if (picked.startsWith('3.')) tab = 'windows';
    else tab = 'guide';
  }

  if (tab === 'guide') {
    ctx.ui.notify(renderGuideTab(snapshot), 'info');
    return;
  }

  if (tab === 'squads') {
    if (snapshot.squads.length === 0) {
      ctx.ui.notify(renderAdminView(snapshot, 'squads'), 'info');
      return;
    }
    const labelMap = new Map();
    const rows = snapshot.squads.map((sq) => {
      const active = sq.seats.filter((s) => s.state !== 'retired');
      const online = active.filter((s) => s.liveStatus === 'online').length;
      const unknown = active.some((s) => s.liveStatus === 'unknown');
      const seatSummary = unknown ? `${active.length} seats · status unknown` : `${online}/${active.length} online`;
      const base = `${sq.name} (${sq.status} · ${seatSummary})`;
      const label = labelMap.has(base) ? `${base} — ${sq.workspace}` : base;
      labelMap.set(label, sq);
      return label;
    });
    const picked = await ctx.ui.select(
      showAllProjects ? 'Squads across all projects' : `Squads in ${snapshot.projectName}`,
      [...rows, 'Show summary table'],
    );
    if (!picked) return;
    if (picked === 'Show summary table') {
      ctx.ui.notify(renderAdminView(snapshot, 'squads'), 'info');
      return;
    }
    const sq = labelMap.get(picked);
    if (!sq) return;
    ctx.ui.notify(buildSquadDetailText(sq), 'info');
    return;
  }

  if (tab === 'experts') {
    const rows = [
      '+ Create a new custom expert',
      ...snapshot.experts.map((e) => `Expert: ${e.id} ${runtimeTag(e.runtime)} — ${e.summary || e.title}`),
      ...snapshot.formations.map((f) => `Preset: ${f.name} — ${f.seats.map((s) => s.role).join(' + ')}`),
      'Show full catalog',
    ];
    const picked = await ctx.ui.select('Experts & Presets', rows);
    if (!picked) return;
    if (picked === 'Show full catalog') {
      ctx.ui.notify(renderAdminView(snapshot, 'experts'), 'info');
      return;
    }
    if (picked === '+ Create a new custom expert') {
      const id = await ctx.ui.input('New expert ID (lowercase slug, e.g. data-analyst):');
      if (!id || !id.trim()) return;
      const title = await ctx.ui.input('Display title (e.g. Data Analyst):');
      if (!title || !title.trim()) return;
      const runtimePick = await ctx.ui.select('Default app for this expert:', ['Pi', 'Antigravity']);
      if (!runtimePick) return;
      const summary = await ctx.ui.input('Short 1-line summary of what they own (optional):');
      if (summary === undefined || summary === null) return;
      try {
        const created = createExpert({
          cwd,
          id: id.trim(),
          title: title.trim(),
          runtime: runtimePick === 'Antigravity' ? 'agy' : 'pi',
          summary: summary.trim(),
        });
        ctx.ui.notify(`Created custom expert "${created.id}" (${created.title}).`, 'info');
      } catch (err) {
        ctx.ui.notify(err instanceof Error ? err.message : String(err), 'error');
      }
      return;
    }
    if (picked.startsWith('Expert: ')) {
      const id = picked.slice('Expert: '.length).split(' ')[0];
      const full = resolveExpert(cwd, id);
      ctx.ui.notify(`${full.title} (${full.id}) ${runtimeTag(full.runtime)}\n\n${full.body}`, 'info');
      return;
    }
    if (picked.startsWith('Preset: ')) {
      const name = picked.slice('Preset: '.length).split(' ')[0];
      const form = snapshot.formations.find((f) => f.name === name);
      if (form) {
        ctx.ui.notify(
          `${form.name}\n${form.description}\n\nSeats:\n${form.seats.map((s) => `- ${s.role} -> ${s.expert}`).join('\n')}\n\nSay to Main: "Assemble a squad using the ${form.name} preset"`,
          'info',
        );
      }
    }
    return;
  }

  if (tab === 'windows') {
    if (!snapshot.windows.available) {
      ctx.ui.notify('pi-comms was not found on this machine yet. Install pi-comms (>= 0.6.0) to view and manage live windows.', 'warning');
      return;
    }
    if (snapshot.windows.error) {
      ctx.ui.notify(`Could not read live windows: ${snapshot.windows.error}`, 'error');
      return;
    }
    if (snapshot.windows.items.length === 0) {
      ctx.ui.notify(renderAdminView(snapshot, 'windows'), 'info');
      return;
    }
    const itemByLabel = new Map();
    const rows = snapshot.windows.items.map((w) => {
      const state = w.status === 'online' ? (w.managed ? '● Online' : '● External') : w.managed ? '○ Disconnected (managed)' : '○ Saved offline';
      const owner = w.squad ? `Squad: ${w.squad}` : 'Solo';
      const name = w.name || w.id.slice(0, 8);
      const label = `${name} ${runtimeTag(w.runtime)} · ${state} · ${owner} · ${w.id}`;
      itemByLabel.set(label, w);
      return label;
    });
    const picked = await ctx.ui.select('Live & Saved Windows — pick one to act on', [...rows, 'Show table only']);
    if (!picked) return;
    if (picked === 'Show table only') {
      ctx.ui.notify(renderAdminView(snapshot, 'windows'), 'info');
      return;
    }
    const win = itemByLabel.get(picked);
    if (!win) return;
    const actions = [];
    if (win.status !== 'online') {
      if (win.managed) actions.push('Close window');
      actions.push('Wake window');
    } else if (win.managed) {
      actions.push('Close window');
    } else {
      actions.push('Info only (external window — close it directly in its own terminal)');
    }
    actions.push('Cancel');
    const action = await ctx.ui.select(`${win.name || win.id.slice(0, 8)} ${runtimeTag(win.runtime)}`, actions);
    if (!action || action === 'Cancel' || action.startsWith('Info only')) return;
    try {
      const verb = action === 'Wake window' ? 'wake' : 'stop';
      await runCommsWindowAction(verb, win.id, win.runtime);
      ctx.ui.notify(
        verb === 'wake'
          ? `Woke ${win.name || win.id.slice(0, 8)} (${win.runtime === 'pi' ? 'Pi' : 'Antigravity'}).`
          : `Closed ${win.name || win.id.slice(0, 8)}.`,
        'info',
      );
    } catch (err) {
      ctx.ui.notify(err instanceof Error ? err.message : String(err), 'error');
    }
  }
}

export default function piSquadsExtension(pi) {
  pi.registerCommand('squads', {
    description: "Captain's View floating modal: squads, experts, windows, and plain-English guide (/squads [squads|experts|windows|guide])",
    getArgumentCompletions: (prefix) => {
      const trimmed = prefix.trimStart().toLowerCase();
      if (trimmed.includes(' ')) return null;
      const matches = SUBCOMMANDS.filter((item) => item.value.startsWith(trimmed));
      return matches.length > 0 ? matches : null;
    },
    handler: async (args, ctx) => {
      const cwd = ctx.cwd || process.cwd();
      const rawTokens = args.trim().split(/\s+/).filter(Boolean);
      const showAllProjects = rawTokens.includes('--all');
      const positionalTokens = rawTokens.filter((t) => t !== '--all');
      const rawTab = positionalTokens[0] || '';
      const initialTab = rawTab ? normalizeTab(rawTab) : 'squads';

      if (rawTab && !initialTab) {
        ctx.ui?.notify?.(`Unknown /squads tab "${rawTab}". Try: /squads squads | experts | windows | guide`, 'warning');
        return;
      }

      if (ctx.hasUI && typeof ctx.ui?.custom === 'function' && (!ctx.mode || ctx.mode === 'tui')) {
        await openCaptainModal(ctx, (modal) =>
          runModalSession(modal, { cwd, initialTab, initialAll: showAllProjects }),
        );
        return;
      }

      await runFallbackSelect(args, ctx);
    },
  });
}
