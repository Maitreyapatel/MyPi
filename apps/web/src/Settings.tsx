import { toast } from './ui/Toast.js';
import { useCallback, useEffect, useState } from 'react';
import type { MemoryStatus, ModelTrouble } from '@mypi/shared';
import { api, errorText } from './api.js';
import type { EvidenceChoice, EvidenceChoices, EvidencePost } from './evidence/evidence.js';
import { host } from './host.js';
import { CardInline } from './markdown.js';
import { onEvent } from './store.js';
import { EVIDENCE_SENT, evidenceAnswers } from './words.js';
import { ResearchSettings } from './research/ResearchSettings.js';
import { checkerChoice, checkerOptions, checkerSetting } from './research/checker.js';
import { AgentUses, OtherAgents } from './OtherAgents.js';
import { AtComputer } from './ui/AtComputer.js';
import { ThemeChoice } from './ui/ThemeChoice.js';
import { withCode } from './today/GetStarted.js';
import { ago } from './util.js';

interface Settings {
  extraction: boolean;
  dailyExtractions: number;
  recallTokens: number;
  model?: string | null;
  researchModel?: string | null;
  /** 0.31: the second opinion runs get unless they name one; null is off. */
  researchCheckerModel?: string | null;
  chatModel?: string | null;
  chatDailyTurns?: number;
  summaryHour?: number;
  teamPublishDelay?: number;
  teamShareRuns?: boolean;
  teamDigestDay?: number;
  /** 0.20: every project you work in syncs to your private workspace. */
  cloudSyncAll?: boolean;
  /** 0.20: notes about you and session summaries reach your other computers. */
  cloudSyncMe?: boolean;
  /** 0.33: posting evidence on pull requests, in projects with no answer of their own. */
  evidencePost?: EvidencePost;
  /** 0.34: counts of how team rules were used go to the team's server, as totals. */
  teamShareUse?: boolean;
}
/** Why a project's own answer posts nothing here, in a few words; empty when it may. */
const OFF: Record<string, string> = {
  'no-server': 'It syncs to no MyPi server, so nothing is posted.',
  'no-repository': 'It has no git remote, so it has no pull requests.',
  'not-offered': 'Its MyPi server does not post cards.',
};
/**
 * Evidence on pull requests (0.33, STEP1 E4): the answer for projects with none of their own, and
 * each project with one, each changeable. What leaves the computer is decided only there: a page
 * through the server shows the answers, and says where to change them.
 */
function EvidenceSettings({
  value,
  save,
}: {
  value: EvidencePost | undefined;
  save: (post: EvidencePost) => void;
}) {
  const [choices, setChoices] = useState<EvidenceChoices | null>(null);
  const load = useCallback(() => {
    if (host().can('evidence/choices'))
      api<EvidenceChoices>('evidence/choices', {}).then(setChoices, () => {});
  }, []);
  useEffect(() => {
    load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onEvent((e) => {
      if (e.type !== 'evidence.changed') return;
      clearTimeout(timer);
      timer = setTimeout(load, 500);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [load]);
  const here = host().canSet('evidencePost') && host().can('evidence/choose');
  const answers = evidenceAnswers('');
  const choose = async (c: EvidenceChoice, post: EvidencePost) => {
    try {
      await api('evidence/choose', { project: c.project, post });
      toast(evidenceAnswers(c.name ?? 'this project').find((a) => a.post === post)!.done);
    } catch (error) {
      toast(errorText(error));
    }
    load();
  };
  const options = answers.map((a) => (
    <option key={a.post} value={a.post}>
      {a.label}
    </option>
  ));
  const projects = choices?.projects ?? [];
  return (
    <>
      {!here && (
        <p className="notice small">
          <CardInline
            text={`Posting evidence is set at ${host().computer ?? 'the computer'} only: \`mypi settings evidence-post\` there, or \`mypi evidence choose\` in a project.`}
          />
        </p>
      )}
      <label className="setting">
        <span>
          <strong>Post evidence on pull requests</strong>
          <span className="muted small">
            For projects with no answer of their own. {EVIDENCE_SENT}
          </span>
        </span>
        <select
          aria-label="Post evidence on pull requests"
          value={value ?? choices?.default ?? 'ask'}
          disabled={!here}
          onChange={(e) => save(e.target.value as EvidencePost)}
        >
          {options}
        </select>
      </label>
      {projects.length > 0 && (
        <>
          <p className="muted small">Projects with an answer of their own:</p>
          {projects.map((c) => (
            <label key={c.project} className="setting">
              <span>
                <strong>{c.name}</strong>
                {c.off && OFF[c.off] && <span className="muted small">{OFF[c.off]}</span>}
              </span>
              <select
                aria-label={`Post evidence for ${c.name ?? 'this project'}`}
                value={c.choice ?? c.default}
                disabled={!here}
                onChange={(e) => void choose(c, e.target.value as EvidencePost)}
              >
                {options}
              </select>
            </label>
          ))}
        </>
      )}
    </>
  );
}
/** The second opinion runs get unless they name one (0.31): off, Pi, or an agent that can run. */
function CheckerSetting({
  value,
  save,
}: {
  value: string | null | undefined;
  save: (checker: string | null) => void;
}) {
  const [agents, setAgents] = useState<{ agent: string; label: string }[]>([]);
  useEffect(() => {
    if (host().can('agents/status'))
      api<{ agents: { agent: string; label: string; canRun?: boolean }[] }>(
        'agents/status',
        {},
      ).then(
        (r) => setAgents(r.agents.filter((a) => a.canRun)),
        () => {},
      );
  }, []);
  const now = checkerChoice(value);
  return (
    <label className="setting">
      <span>
        <strong>Second opinion</strong>
        <span className="muted small">
          Another agent reads each kept change, and checks a Build&apos;s result against its goal.
          Off unless you choose one. Its model calls count in each run&apos;s cost.
        </span>
      </span>
      <select
        aria-label="Second opinion"
        value={now}
        disabled={!host().canSet('researchCheckerModel')}
        onChange={(e) => save(checkerSetting(e.target.value))}
      >
        {checkerOptions(agents, now).map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}
/** Models that were refused the last time MyPi used them (0.35), each with the one thing to do. */
function Troubles({ troubles }: { troubles: ModelTrouble[] }) {
  return (
    <>
      {troubles.map((t) => (
        <p key={t.ref} className="notice warn small">
          <strong>{t.text}</strong> {withCode(t.fix)}{' '}
          <span className="muted">Last tried {ago(t.at)}. This goes away once it works again.</span>
        </p>
      ))}
    </>
  );
}
export function SettingsPage({ status }: { status: MemoryStatus | null }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  useEffect(() => {
    api<Settings>('memory/settings', {}).then(setSettings, () => {});
  }, []);
  if (!settings) return <p className="muted">Loading…</p>;
  const save = async (patch: Partial<Settings>) => {
    const next = await api<Settings>('memory/settings', { patch });
    setSettings(next);
    toast('Saved.');
  };
  return (
    <section className="settings">
      <h2>Appearance</h2>
      <div className="setting">
        <span>
          <strong>Theme</strong>
          <span className="muted small">
            Auto follows your system. Your choice is kept in this browser.
          </span>
        </span>
        <ThemeChoice />
      </div>
      <h2>Agents</h2>
      <p className="muted small">
        Pi is MyPi&apos;s own agent. Use MyPi inside Claude Code and Codex too: its tools, your
        notes with each prompt, their sessions here, and learning from them. The same as{' '}
        <code>mypi connect</code>.
      </p>
      <Troubles troubles={status?.troubles ?? []} />
      <OtherAgents />
      <AgentUses settings={settings} save={(patch) => void save(patch)} />
      <h2>Cloud</h2>
      {!host().canSet('cloudSyncAll') && <AtComputer what="What syncs" />}
      <label className="setting">
        <input
          type="checkbox"
          checked={settings.cloudSyncAll ?? true}
          disabled={!host().canSet('cloudSyncAll')}
          onChange={(e) => void save({ cloudSyncAll: e.target.checked })}
        />
        <span>
          <strong>Sync every project you work in</strong>
          <span className="muted small">
            To your private workspace, once you sign in. Off: only projects you turn on with{' '}
            <code>mypi cloud on</code>.
          </span>
        </span>
      </label>
      <label className="setting">
        <input
          type="checkbox"
          checked={settings.cloudSyncMe ?? true}
          disabled={!host().canSet('cloudSyncMe')}
          onChange={(e) => void save({ cloudSyncMe: e.target.checked })}
        />
        <span>
          <strong>Sync notes about you and session summaries to your other computers</strong>
          <span className="muted small">
            They never go to a team. Your MyPi can use one to answer a teammate only when you send
            that answer, or where you allowed it. Off: they stay on this computer.
          </span>
        </span>
      </label>
      <h2>Team</h2>
      {!host().canSet('teamShareRuns') && <AtComputer what="What goes to your team" />}
      <label className="setting">
        <span>
          <strong>Minutes before a new note goes to your team</strong>
          <span className="muted small">Time to keep it private. Only for team projects.</span>
        </span>
        <input
          type="number"
          min={0}
          max={1440}
          value={settings.teamPublishDelay ?? 10}
          disabled={!host().canSet('teamPublishDelay')}
          onChange={(e) => void save({ teamPublishDelay: Number(e.target.value) })}
        />
      </label>
      <label className="setting">
        <input
          type="checkbox"
          checked={settings.teamShareRuns ?? true}
          disabled={!host().canSet('teamShareRuns')}
          onChange={(e) => void save({ teamShareRuns: e.target.checked })}
        />
        <span>
          <strong>Share the results of finished runs</strong>
          <span className="muted small">
            Goal, result, what worked and what failed. Never transcripts or code.
          </span>
        </span>
      </label>
      <label className="setting">
        <input
          type="checkbox"
          checked={settings.teamShareUse ?? true}
          disabled={!host().canSet('teamShareUse')}
          onChange={(e) => void save({ teamShareUse: e.target.checked })}
        />
        <span>
          <strong>Share how team rules are used</strong>
          <span className="muted small">
            Send how often team rules reached and helped your agents. The team sees totals.
          </span>
        </span>
      </label>
      <label className="setting">
        <span>
          <strong>Weekly team digest</strong>
          <span className="muted small">1 is Monday, 7 is Sunday; 0 turns it off.</span>
        </span>
        <input
          type="number"
          min={0}
          max={7}
          value={settings.teamDigestDay ?? 1}
          onChange={(e) => void save({ teamDigestDay: Number(e.target.value) })}
        />
      </label>
      <h2>Evidence</h2>
      <EvidenceSettings
        value={settings.evidencePost}
        save={(evidencePost) => void save({ evidencePost })}
      />
      <h2>Memory</h2>
      <label className="setting">
        <input
          type="checkbox"
          checked={settings.extraction}
          onChange={(e) => void save({ extraction: e.target.checked })}
        />
        <span>
          <strong>Learn from my sessions</strong>
          <span className="muted small">
            After a session goes quiet, MyPi saves durable notes. Every change can be undone.
          </span>
        </span>
      </label>
      <label className="setting">
        <span>
          <strong>Learning calls per day</strong>
          <span className="muted small">Each idle or finished session uses one model call.</span>
        </span>
        <input
          type="number"
          min={0}
          max={500}
          value={settings.dailyExtractions}
          onChange={(e) => void save({ dailyExtractions: Number(e.target.value) })}
        />
      </label>
      <label className="setting">
        <span>
          <strong>Recall size (tokens)</strong>
          <span className="muted small">
            Upper limit for notes added to one message. Smaller is cheaper; nothing is added when
            nothing is relevant.
          </span>
        </span>
        <input
          type="number"
          min={100}
          max={4000}
          step={100}
          value={settings.recallTokens}
          onChange={(e) => void save({ recallTokens: Number(e.target.value) })}
        />
      </label>
      <label className="setting">
        <span>
          <strong>Model for learning</strong>
          <span className="muted small">
            Empty uses your chat model ({status?.extraction.model ?? 'not logged in'}). Example:
            openai/gpt-6.1-sol
          </span>
        </span>
        <input
          type="text"
          placeholder="provider/model"
          defaultValue={settings.model ?? ''}
          onBlur={(e) => void save({ model: e.target.value.trim() || null })}
        />
      </label>
      <h2>Runs</h2>
      <label className="setting">
        <span>
          <strong>Model for runs</strong>
          <span className="muted small">
            Empty uses your chat model. Budgets are set per spec (attempts, hours, timeouts).
          </span>
        </span>
        <input
          type="text"
          placeholder="provider/model"
          defaultValue={settings.researchModel ?? ''}
          onBlur={(e) => void save({ researchModel: e.target.value.trim() || null })}
        />
      </label>
      <CheckerSetting
        value={settings.researchCheckerModel}
        save={(checker) => void save({ researchCheckerModel: checker })}
      />
      <ResearchSettings />
      <h2>Assistant</h2>
      <label className="setting">
        <span>
          <strong>Model for chats</strong>
          <span className="muted small">
            Ask MyPi, the lead chat and setup chats. Empty uses the model for runs, or the chat
            model.
          </span>
        </span>
        <input
          type="text"
          placeholder="provider/model"
          defaultValue={settings.chatModel ?? ''}
          onBlur={(e) => void save({ chatModel: e.target.value.trim() || null })}
        />
      </label>
      <label className="setting">
        <span>
          <strong>Chat replies per day</strong>
          <span className="muted small">A safety limit across all chats.</span>
        </span>
        <input
          type="number"
          min={0}
          max={2000}
          defaultValue={settings.chatDailyTurns ?? 200}
          onBlur={(e) => void save({ chatDailyTurns: Math.max(0, Number(e.target.value) || 0) })}
        />
      </label>
      <label className="setting">
        <span>
          <strong>Morning summary</strong>
          <span className="muted small">The hour it is written and sent (−1 turns it off).</span>
        </span>
        <input
          type="number"
          min={-1}
          max={23}
          defaultValue={settings.summaryHour ?? 8}
          onBlur={(e) =>
            void save({
              summaryHour: Math.max(-1, Math.min(23, Math.round(Number(e.target.value)))),
            })
          }
        />
      </label>
      {status && (
        <>
          <h2>About</h2>
          <dl className="about small">
            <dt>Memory</dt>
            <dd>
              {status.context} · {status.items.active + status.items.pinned} notes · learning{' '}
              {status.extraction.enabled
                ? status.extraction.model
                  ? 'on'
                  : 'needs a login'
                : 'off'}
            </dd>
            <dt>Memory folder</dt>
            <dd>
              <code>{status.vault}</code>
            </dd>
            <dt>Search</dt>
            <dd>
              {status.embeddings === 'on'
                ? 'Keywords and meaning'
                : `Keywords only (run ${status.command} memory install-search)`}
            </dd>
            <dt>Archive</dt>
            <dd>
              {status.archived} messages from {status.sessions} sessions
            </dd>
          </dl>
        </>
      )}
    </section>
  );
}
