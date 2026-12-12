import { createExpert, resolveExpert } from '../src/experts.mjs';
import {
  buildAdminSnapshotAsync,
  renderAdminView,
  renderGuideTab,
  runCommsWindowAction,
} from '../src/admin.mjs';

const SUBCOMMANDS = [
  { value: 'squads', label: 'squads', description: 'View squads, goals, and live seat status' },
  { value: 'experts', label: 'experts', description: 'Browse experts, presets, or create your own' },
  { value: 'windows', label: 'windows', description: 'View, wake, or close Pi & Antigravity windows' },
  { value: 'guide', label: 'guide', description: 'Plain-English glossary, 3-step quick start, and cheat sheet' },
];

export default function piSquadsExtension(pi) {
  pi.registerCommand('squads', {
    description: "Captain's View: squads, experts, windows, and plain-English guide (/squads [squads|experts|windows|guide])",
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
      const arg = (positionalTokens[0] || '').toLowerCase();

      if (arg === 'guide' || arg === 'help' || arg === 'tutorial' || arg === '4') {
        ctx.ui.notify(renderGuideTab(null), 'info');
        return;
      }

      if (!ctx.hasUI) {
        const snapshot = await buildAdminSnapshotAsync({ cwd, all: showAllProjects });
        ctx.ui.notify(renderAdminView(snapshot, arg || 'squads'), 'info');
        return;
      }

      let selectedTab = arg;
      if (!selectedTab) {
        const snapshot = await buildAdminSnapshotAsync({ cwd, all: showAllProjects });
        const squadCount = snapshot.squads.length;
        const expertCount = snapshot.experts.length;
        const winCount = snapshot.windows.items.length;
        const choice = await ctx.ui.select("Captain's View — pick a tab", [
          `1 · Squads (${squadCount} in ${showAllProjects ? 'all projects' : snapshot.projectName})`,
          `2 · Experts & Presets (${expertCount} available)`,
          `3 · Windows (${snapshot.windows.error ? 'unavailable' : `${winCount} open/saved across Pi & Antigravity`})`,
          '4 · Guide & Glossary (terms, quick start, what you can do)',
        ]);
        if (!choice) return;
        if (choice.startsWith('1')) selectedTab = 'squads';
        else if (choice.startsWith('2')) selectedTab = 'experts';
        else if (choice.startsWith('3')) selectedTab = 'windows';
        else selectedTab = 'guide';
      }

      if (selectedTab === 'guide' || selectedTab === 'help' || selectedTab === 'tutorial' || selectedTab === '4') {
        ctx.ui.notify(renderGuideTab(null), 'info');
        return;
      }

      if (selectedTab === 'squads' || selectedTab === 'list' || selectedTab === '1') {
        const snapshot = await buildAdminSnapshotAsync({ cwd, all: showAllProjects });
        const rows = snapshot.squads.map((sq) => {
          const active = sq.seats.filter((s) => s.state !== 'retired');
          const online = active.filter((s) => s.liveStatus === 'online').length;
          const wsHint = showAllProjects ? ` · ${sq.workspace}` : '';
          return {
            squad: sq,
            label: `${sq.status === 'active' || online > 0 ? '●' : '○'} ${sq.name} (${sq.status} · ${online}/${active.length} online)${wsHint}${sq.goal ? ` — ${sq.goal.slice(0, 40)}` : ''}`,
          };
        });
        const viewAllOption = showAllProjects ? 'Show current project only' : 'Show squads across all projects';
        const picked = await ctx.ui.select(
          `Squads (${showAllProjects ? 'all projects' : snapshot.projectName})`,
          ['View summary card', ...rows.map((r) => r.label), viewAllOption],
        );
        if (!picked) return;
        if (picked === 'View summary card') {
          ctx.ui.notify(renderAdminView(snapshot, 'squads'), 'info');
          return;
        }
        if (picked === viewAllOption) {
          const nextSnap = await buildAdminSnapshotAsync({ cwd, all: !showAllProjects });
          ctx.ui.notify(renderAdminView(nextSnap, 'squads'), 'info');
          return;
        }
        const match = rows.find((r) => r.label === picked)?.squad;
        if (!match) return;
        const details = [
          `Squad "${match.name}" (${match.status})`,
          `Project: ${match.workspace}`,
          ...(match.goal ? [`Goal: ${match.goal}`] : []),
          '',
          ...match.seats
            .filter((s) => s.state !== 'retired')
            .map(
              (s) =>
                `- ${s.role} [${s.runtime === 'pi' ? 'Pi' : 'Antigravity'}] · ${s.liveStatus} · ${s.expert}`,
            ),
          '',
          `Say to Main: "Regroup ${match.name}" or "Park ${match.name}"`,
        ].join('\n');
        ctx.ui.notify(details, 'info');
        return;
      }

      if (selectedTab === 'experts' || selectedTab === 'formations' || selectedTab === '2') {
        const snapshot = await buildAdminSnapshotAsync({ cwd, all: showAllProjects });
        const expRows = snapshot.experts.map((e) => ({
          expert: e,
          label: `${e.id} [${e.runtime === 'pi' ? 'Pi' : 'Antigravity'}] — ${e.summary || e.title}`,
        }));
        const picked = await ctx.ui.select('Experts & Presets', [
          'View full catalog & presets card',
          '+ Create a new custom expert',
          ...expRows.map((r) => r.label),
        ]);
        if (!picked) return;
        if (picked === 'View full catalog & presets card') {
          ctx.ui.notify(renderAdminView(snapshot, 'experts'), 'info');
          return;
        }
        if (picked === '+ Create a new custom expert') {
          const id = await ctx.ui.input('Expert ID (lowercase slug, e.g. data-analyst)');
          if (!id?.trim()) return;
          const title = await ctx.ui.input('Display title (e.g. Data Analyst)');
          if (!title?.trim()) return;
          const rtChoice = await ctx.ui.select('Default app for this expert', ['Pi', 'Antigravity']);
          if (!rtChoice) return;
          const summary = await ctx.ui.input('Short 1-line summary of what they own (optional; Enter to skip, Esc to cancel)');
          if (summary === undefined) return;
          try {
            const created = createExpert({
              cwd,
              id: id.trim(),
              title: title.trim(),
              runtime: rtChoice === 'Antigravity' ? 'agy' : 'pi',
              summary: summary.trim(),
            });
            ctx.ui.notify(`Created custom expert "${created.id}" (${created.title}, ${rtChoice}).`, 'info');
          } catch (err) {
            ctx.ui.notify(err instanceof Error ? err.message : String(err), 'error');
          }
          return;
        }
        const chosen = expRows.find((r) => r.label === picked)?.expert;
        if (!chosen) return;
        const full = resolveExpert(cwd, chosen.id);
        ctx.ui.notify(
          `${full.title} (${full.id}) [${full.runtime === 'pi' ? 'Pi' : 'Antigravity'}]\n\n${full.body}`,
          'info',
        );
        return;
      }

      if (selectedTab === 'windows' || selectedTab === 'window' || selectedTab === '3') {
        const snapshot = await buildAdminSnapshotAsync({ cwd, all: showAllProjects });
        if (!snapshot.windows.available || snapshot.windows.error || snapshot.windows.items.length === 0) {
          ctx.ui.notify(renderAdminView(snapshot, 'windows'), snapshot.windows.error ? 'warning' : 'info');
          return;
        }
        const winRows = snapshot.windows.items.map((w) => {
          const badge = w.runtime === 'pi' ? '[Pi]' : '[Antigravity]';
          const status = w.status === 'online' ? (w.managed ? '● Online' : '● External') : '○ Saved offline';
          const owner = w.squad ? `Squad: ${w.squad}` : 'Solo';
          const wsHint = w.cwd ? ` · ${w.cwd}` : '';
          return {
            win: w,
            label: `${badge} ${w.name || w.id.slice(0, 8)} · ${status} · ${owner}${wsHint} · ${w.id}`,
          };
        });
        const picked = await ctx.ui.select('Windows (Pi & Antigravity)', [
          'View full windows card',
          ...winRows.map((r) => r.label),
        ]);
        if (!picked) return;
        if (picked === 'View full windows card') {
          ctx.ui.notify(renderAdminView(snapshot, 'windows'), 'info');
          return;
        }
        const win = winRows.find((r) => r.label === picked)?.win;
        if (!win) return;
        const targetSummary = `${win.name || win.id} (${win.id.slice(0, 8)}${win.cwd ? `, ${win.cwd}` : ''})`;
        if (win.status !== 'online') {
          const actions = win.managed ? ['Close window', 'Wake window', 'Cancel'] : ['Wake window', 'Cancel'];
          const act = await ctx.ui.select(
            `${targetSummary} is ${win.managed ? 'disconnected / starting (managed)' : 'saved offline'}`,
            actions,
          );
          if (act === 'Close window') {
            try {
              await runCommsWindowAction('stop', win.id, win.runtime);
              ctx.ui.notify(`Closed ${win.name || win.id}.`, 'info');
            } catch (err) {
              ctx.ui.notify(err instanceof Error ? err.message : String(err), 'error');
            }
            return;
          }
          if (act !== 'Wake window') return;
          try {
            await runCommsWindowAction('wake', win.id, win.runtime);
            ctx.ui.notify(`Woke ${win.name || win.id} (${win.runtime === 'pi' ? 'Pi' : 'Antigravity'}).`, 'info');
          } catch (err) {
            ctx.ui.notify(err instanceof Error ? err.message : String(err), 'error');
          }
          return;
        }
        if (!win.managed) {
          ctx.ui.notify(
            `${targetSummary} is an external window not opened by pi-comms (close it directly in its terminal).`,
            'info',
          );
          return;
        }
        const act = await ctx.ui.select(`${targetSummary} is running`, ['Close window', 'Cancel']);
        if (act !== 'Close window') return;
        try {
          await runCommsWindowAction('stop', win.id, win.runtime);
          ctx.ui.notify(`Closed ${win.name || win.id}.`, 'info');
        } catch (err) {
          ctx.ui.notify(err instanceof Error ? err.message : String(err), 'error');
        }
        return;
      }

      ctx.ui.notify(
        `Unknown /squads tab "${arg}". Try: /squads squads | experts | windows | guide`,
        'warning',
      );
    },
  });
}
