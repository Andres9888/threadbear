// The "Add this rule" card (experiments/memoryVault.md). Each rule a
// thread's agent proposed with propose_rule during a turn becomes an ask on
// the card that turn ends with, written here from the stored proposal (what
// approving it adds, and where), never from the agent's words, so it can't
// be misworded. Mike's Add approves exactly that proposal and Skip dismisses
// it, by the same path as Librarian > Memory's buttons. Only his answer from
// his own apps counts: the runner matches it to the ask by the card it put
// up (Runner.settleRuleAnswers), and a thread's key never sends answers
// (rpc-gate.ts), so an agent can neither answer the card nor forge one.
import type { Ask } from './protocol.ts';
import type { MemoryVault, ProposalChange, RuleProposalNote } from './memory-vault.ts';

// Cards a turn's rules get at most; the rest wait in Librarian, as the last card says.
export const MAX_RULE_CARDS = 3;
export const RULE_ADD = 'Add';
export const RULE_SKIP = 'Skip';
// Under needs.ts's MAX_ACTION (500), with room for the last card's note. A
// rule that can't be shown whole gets no card: Librarian shows it.
const MAX_QUESTION = 420;

// What the runner needs of the vault (main.ts, from MemoryVault and its RPC methods).
export type RuleProposalHost = {
  // The memoryVault experiment is on: while it's off, cards are left as they are.
  on?(): boolean;
  // What a pending proposal would change now, or undefined once it's gone.
  change(id: string): ProposalChange | undefined;
  // Mike's Add or Skip: memoryVault.approveProposal or dismissProposal, as Librarian's.
  settle(id: string, add: boolean): { ok: boolean; error?: string };
  // A vault file's approved text now.
  read(rel: string): string | undefined;
};

/**
 * The host as main.ts makes it, and the tests too: proposals only while the
 * experiment is on, and Add or Skip through the vault's own RPC methods
 * (memoryVaultMethods: Librarian's approve and dismiss, which also write
 * the approved rules out and tell the apps).
 */
export function ruleProposalHost(o: { on: () => boolean; vault: Pick<MemoryVault, 'proposalChange' | 'read'>; methods: () => Record<string, ((p: Record<string, unknown>) => unknown) | undefined> }): RuleProposalHost {
  return {
    on: o.on,
    change: (id) => (o.on() ? o.vault.proposalChange(id) : undefined),
    settle: (id, add) => {
      try {
        const m = o.methods()[add ? 'memoryVault.approveProposal' : 'memoryVault.dismissProposal'];
        if (!m) return { ok: false, error: 'the memory vault is not set up' };
        m({ id });
        return { ok: true };
      } catch (e) {
        return { ok: false, error: String((e as Error)?.message ?? e) };
      }
    },
    read: (rel) => o.vault.read(rel),
  };
}

// One rule ask on a thread's open card: which ask (its index and words),
// which proposal, where it goes and what it adds.
export type RuleAsk = { index: number; id: string; question: string; rel: string; where: string; lines: string[] };

function targetLabel(rel: string, project?: { id: string; title: string }): string | undefined {
  if (rel === 'global/RULES.md') return 'your global rules';
  const topic = /^global\/rules\/(.+)\.md$/.exec(rel)?.[1];
  if (topic) return `your rule topic "${topic}"`;
  const crew = /^projects\/([^/]+)\/CREW\.md$/.exec(rel)?.[1];
  if (crew) return `the "${project?.id === crew ? project.title : crew}" project's crew rules`;
  return undefined;
}

const quoted = (lines: string[]) => lines.map((l) => `"${l}"`).join(' and ');

/**
 * The ask's words for a proposal: where it goes (and how many more wait in
 * Librarian, on the last card), then what it adds (and takes out), exactly,
 * last, so nothing in a rule's own words can change what comes before.
 */
export function ruleQuestion(change: ProposalChange, project?: { id: string; title: string }, more = 0): { question: string; where: string } | undefined {
  const where = targetLabel(change.targetPath, project);
  if (!where || !change.added.length) return undefined;
  const rest = more ? ` (${more} more ${more === 1 ? 'waits' : 'wait'} in Librarian > Memory)` : '';
  const question = change.removed.length
    ? `Change ${where}${rest}: add ${quoted(change.added)} and take out ${quoted(change.removed)}`
    : `Add ${change.added.length > 1 ? 'these rules' : 'this rule'} to ${where}${rest}: ${quoted(change.added)}`;
  return question.length <= MAX_QUESTION + rest.length ? { question, where } : undefined;
}

/**
 * The rule asks for a turn's proposals, in the order made: each proposal
 * still waiting, once, at most MAX_RULE_CARDS of them, the last saying how
 * many more wait in Librarian. Indexes count from `from`, the card's asks
 * before them.
 */
export function ruleAsks(notes: RuleProposalNote[], host: RuleProposalHost, from: number): { asks: Ask[]; held: RuleAsk[] } {
  const held: (RuleAsk & { change: ProposalChange; project?: { id: string; title: string } })[] = [];
  const seen = new Set<string>();
  let rest = 0;
  for (const n of notes) {
    if (seen.has(n.id)) continue;
    seen.add(n.id);
    const change = host.change(n.id);
    if (!change) continue;
    const q = ruleQuestion(change, n.project);
    if (!q || held.length >= MAX_RULE_CARDS || held.some((h) => h.question === q.question)) {
      rest++;
      continue;
    }
    held.push({ index: from + held.length, id: n.id, question: q.question, rel: change.targetPath, where: q.where, lines: change.added, change, ...(n.project ? { project: n.project } : {}) });
  }
  const last = held.at(-1);
  if (last && rest) last.question = ruleQuestion(last.change, last.project, rest)?.question ?? last.question;
  return { asks: held.map((h) => ({ action: h.question, options: [RULE_ADD, RULE_SKIP] })), held: held.map(({ change: _c, project: _p, ...h }) => h) };
}

/** Whether a proposal noted now will have a card (propose_rule's answer to the agent). */
export function ruleCarded(notes: RuleProposalNote[], host: RuleProposalHost, id: string): boolean {
  return ruleAsks(notes, host, 0).held.some((h) => h.id === id);
}

const words = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Mike's pick on a rule ask: Add, Skip, or his own words (undefined), which leave it waiting. */
export function rulePick(answer: string): 'add' | 'skip' | undefined {
  const a = words(answer).toLowerCase();
  return a === 'add' ? 'add' : a === 'skip' ? 'skip' : undefined;
}

export function sameAsk(held: RuleAsk, action: string): boolean {
  return words(held.question) === words(action);
}

// Its lines all in the file now: approved (here, in Librarian or by another card).
function inFile(held: RuleAsk, host: RuleProposalHost): boolean {
  const have = new Set((host.read(held.rel) ?? '').split('\n').map((l) => l.trim()));
  return held.lines.every((l) => have.has(l));
}

/**
 * Settles one rule ask Mike answered: the note his agent gets with its next
 * message, and whether the ask is done with. A proposal already approved or
 * dismissed in Librarian is done with too, and the note says which.
 */
export function settleRuleAsk(held: RuleAsk, pick: 'add' | 'skip', host: RuleProposalHost): { note: string; resolved: boolean } {
  const rule = quoted(held.lines);
  if (!host.change(held.id)) return { note: goneNote(held, host), resolved: true };
  const res = host.settle(held.id, pick === 'add');
  if (res.ok) {
    return { note: pick === 'add' ? `The user added the rule ${rule} to ${held.where} from its card.` : `The user skipped the rule ${rule} on its card, so it was dismissed and not added to ${held.where}.`, resolved: true };
  }
  if (!host.change(held.id)) return { note: goneNote(held, host), resolved: true };
  return { note: `The user picked ${pick === 'add' ? 'Add' : 'Skip'} on the rule ${rule}, but it couldn't be done (${res.error ?? 'unknown error'}), so it still waits in Librarian > Memory.`, resolved: false };
}

/** The note for a rule ask whose proposal went some other way (Librarian, another thread's card). */
export function goneNote(held: RuleAsk, host: RuleProposalHost): string {
  const rule = quoted(held.lines);
  return inFile(held, host) ? `The rule ${rule} you proposed was approved outside this thread (in Librarian > Memory), so it's in ${held.where} now.` : `The rule ${rule} you proposed was dismissed outside this thread (in Librarian > Memory), so it isn't in ${held.where}.`;
}

/** The notes as one line for the front of the agent's next message. */
export function ruleNewsLine(notes: string[]): string {
  return `[Threadbear note on the rules you proposed: ${notes.join(' ')}]`;
}
