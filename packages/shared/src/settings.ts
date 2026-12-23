import { UserError } from './errors.js';

/** One MyPi setting: the stored key, its `mypi settings` name, and what values it takes. */
export interface SettingSpec {
  key: string;
  cli: string;
  group: 'Memory' | 'Team' | 'Research' | 'Chat' | 'Summary' | 'Alerts' | 'Browser';
  /**
   * `agent` (0.31): `pi`, `claude-code`, `codex` or a model, as `model` takes. `choice` (0.33):
   * one of `choices`.
   */
  kind: 'bool' | 'int' | 'model' | 'agent' | 'text' | 'url' | 'choice';
  min?: number;
  max?: number;
  /** The values a `choice` takes (its range column: `ask|always|never`). */
  choices?: string[];
  default: unknown;
  secret?: boolean;
  summary: string;
}
/**
 * Every setting MyPi reads (shown by `mypi settings`). Columns, two spaces apart: group, stored key,
 * `mypi settings` name, kind (`secret` is hidden text), range, default (`-` none), summary.
 */
const TABLE = `
Memory    extraction         learning                bool    -        true             Learn notes from your sessions automatically
Memory    dailyExtractions   learning-calls-per-day  int     0-500    30               Model calls per day for learning
Memory    recallTokens       recall-tokens           int     100-4000  800             Most tokens of notes added to a message
Memory    model              learning-model          model   -        -                Model for learning and organizing: Pi's, claude-code/… or codex/… (empty: your Pi model)
Memory    curateDaily        topic-updates-per-day   int     0-100    12               Model calls per day for organizing topics
Memory    learnClaudeCode    learn-from-claude-code  bool    -        false            Read and learn from Claude Code sessions (mypi connect turns it on)
Memory    learnCodex         learn-from-codex        bool    -        false            Read and learn from Codex sessions (mypi connect turns it on)
Memory    backfillCalls      backfill-calls-per-day  int     0-500    20               Model calls per day for learning from the 30 days before you connected
Memory    relevantBrief      relevant-brief          bool    -        true             Start a session with notes that match its first message (off: the most used notes)
Memory    lastSessionDays    last-session-days       int     0-90     7                Mention the last session only if it ended this many days ago or less
Team      cloudSyncAll       cloud-sync              bool    -        true             Sync every project you work in to your private workspace (off: only those you turn on)
Team      cloudSyncMe        cloud-sync-me           bool    -        true             Sync notes about you and session summaries to your other computers (off: they stay here)
Team      teamPublishDelay   team-publish-delay      int     0-1440   10               Minutes before a new note goes to your team (time to keep it private)
Team      teamShareRuns      team-share-runs         bool    -        true             Share summaries of finished research runs in team projects
Team      teamDigestDay      team-digest-day         int     0-7      1                Day of the weekly team digest (1 Monday … 7 Sunday, 0 off)
Team      evidencePost       evidence-post           choice  ask|always|never  ask    Post evidence cards on pull requests in projects with no answer of their own: ask, always or never. On a private repository, a card may name team rules and teammates
Team      teamShareUse       team-share-use          bool    -        true             Send how often team rules reached and helped your agents (the team sees totals)
Team      agentAnswersPerDay  agent-answers-per-day  int  0-500    40               Answers your MyPi may send teammates by itself each day (0: every question comes to you)
Research  researchModel      research-model          model   -        -                Model for experiment agents: Pi's, claude-code/… or codex/… (empty: your Pi model)
Research  researchLeadModel  lead-model              model   -        -                Model for the lead (empty: the research model)
Research  researchCheckerModel  checker-model        agent   -        -                Second opinion on each run's changes: claude-code, codex, pi or a model (empty: off)
Research  researchMaxAgents  max-agents              int     1-16     6                Most agents working at once in one run
Research  questionMinutes    question-minutes        int     1-1440   30               In Auto mode, minutes before a question takes its default
Chat      chatModel          chat-model              model   -        -                Model for Ask MyPi and the setup chat: Pi's, claude-code/… or codex/… (empty: research model)
Chat      chatDailyTurns     chat-replies-per-day    int     0-2000   200              Most chat replies per day
Summary   summaryHour        summary-hour            int     -1-23    8                Hour of the daily summary (-1 turns it off)
Alerts    notifyDesktop      desktop-alerts          bool    -        true             Desktop pop-ups
Alerts    ntfyTopic          ntfy-topic              text    -        -                ntfy topic for phone alerts (empty: off)
Alerts    ntfyServer         ntfy-server             url     -        https://ntfy.sh  ntfy server
Alerts    ntfyToken          ntfy-token              secret  -        -                ntfy access token, for private servers
Alerts    ntfyDetails        ntfy-details            bool    -        false            Include question text in phone alerts
Alerts    notifyKept         alert-kept              bool    -        false            Alert on every kept change
Alerts    notifyDigest       alert-progress          bool    -        true             Alert with progress updates
Alerts    notifySummary      alert-summary           bool    -        true             Alert with the daily summary
Alerts    notifyTeam         alert-team              bool    -        true             Alert when a teammate comments on your run or note, asks you something, or answers you
Browser   uiPort             ui-port                 int     0-65535  0                Port for mypi ui (0: keep the last one)
Browser   getStarted         get-started             bool    -        true             Show the Get started steps on Today
`;
const value = (raw: string): unknown =>
  raw === '-'
    ? null
    : raw === 'true'
      ? true
      : raw === 'false'
        ? false
        : /^-?\d+$/.test(raw)
          ? Number(raw)
          : raw;
export const SETTINGS: SettingSpec[] = TABLE.trim()
  .split('\n')
  .map((line) => {
    const [group, key, cli, kind, range, fallback, summary] = line.split(/\s{2,}/) as string[];
    const [, min, max] = /^(-?\d+)-(\d+)$/.exec(range!) ?? [];
    return {
      group: group as SettingSpec['group'],
      key: key!,
      cli: cli!,
      kind: (kind === 'secret' ? 'text' : kind) as SettingSpec['kind'],
      ...(min !== undefined ? { min: Number(min), max: Number(max) } : {}),
      ...(kind === 'choice' ? { choices: range!.split('|') } : {}),
      default: value(fallback!),
      ...(kind === 'secret' ? { secret: true } : {}),
      summary: summary!,
    };
  });
/** Edit distance, for "did you mean" (shared by settings and the command list). */
export function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(
        row[j]! + 1,
        next[j - 1]! + 1,
        row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    row = next;
  }
  return row[b.length]!;
}
export function findSetting(name: string): SettingSpec | undefined {
  return SETTINGS.find((x) => x.cli === name || x.key === name);
}
/** Turn a command-line value into the stored value (on/off, numbers, `default` resets). */
export function parseSettingArg(spec: SettingSpec, raw: string): unknown {
  if (raw === 'default' || raw === '') return null;
  if (spec.kind === 'bool') {
    if (/^(on|true|yes|1)$/i.test(raw)) return true;
    if (/^(off|false|no|0)$/i.test(raw)) return false;
    throw new UserError(`${spec.cli} is on or off.`);
  }
  if (spec.kind === 'int') return Number(raw);
  return raw;
}
/** Check a settings change; unknown keys and bad values are errors with a hint. `null` resets. */
export function validatePatch(patch: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(patch)) {
    const spec = findSetting(name);
    if (!spec) {
      const wanted = name.toLowerCase();
      const near = SETTINGS.map((x) => ({ x, d: distance(x.cli, wanted) }))
        .filter((c) => c.d <= 2 || c.x.cli.includes(wanted))
        .sort((a, b) => a.d - b.d)[0]?.x;
      throw new UserError(
        `Unknown setting "${name}".`,
        near ? `Did you mean ${near.cli}?` : 'See `mypi settings`.',
      );
    }
    if (value === null) {
      clean[spec.key] = null;
      continue;
    }
    if (spec.kind === 'bool' && typeof value !== 'boolean')
      throw new UserError(`${spec.cli} is on or off.`);
    if (spec.kind === 'int') {
      const n = Number(value);
      if (!Number.isInteger(n) || n < (spec.min ?? -Infinity) || n > (spec.max ?? Infinity))
        throw new UserError(`${spec.cli} is a whole number from ${spec.min} to ${spec.max}.`);
      clean[spec.key] = n;
      continue;
    }
    // An agent setting (0.31) takes Pi or an agent by name, and `off` turns it off.
    if (spec.kind === 'agent' && typeof value === 'string') {
      if (value === 'off' || value === '') {
        clean[spec.key] = null;
        continue;
      }
      if (value === 'pi' || value === 'claude-code' || value === 'codex') {
        clean[spec.key] = value === 'pi' ? value : `${value}/default`;
        continue;
      }
    }
    if (
      (spec.kind === 'model' || spec.kind === 'agent') &&
      (typeof value !== 'string' || !/^[\w.-]+\/[\w.:[\]-]+$/.test(value))
    )
      throw new UserError(
        spec.kind === 'agent'
          ? `${spec.cli} is claude-code, codex, pi or provider/model, or off.`
          : `${spec.cli} is provider/model, for example openai/gpt-6.1-sol or claude-code/opus.`,
      );
    if (spec.kind === 'choice' && !spec.choices!.includes(value as string)) {
      const names = spec.choices!.map(String);
      throw new UserError(`${spec.cli} is ${names.slice(0, -1).join(', ')} or ${names.at(-1)}.`);
    }
    if (spec.kind === 'url' && (typeof value !== 'string' || !/^https?:\/\//.test(value)))
      throw new UserError(`${spec.cli} is a web address starting with https://.`);
    if (spec.kind === 'text' && typeof value !== 'string')
      throw new UserError(`${spec.cli} is text.`);
    clean[spec.key] = value;
  }
  return clean;
}
