// A Plan first plan (API 72), drawn as a card as the iPhone's PlanCard and
// the Mac's plan card draw it: a port of ThreadbearKit's Plans.title and
// Plans.body. Tests: node --test web/src/plan.test.ts

// The line the title comes from: the plan's first heading, else its first
// line. Unlike the iPhone's, which opens the whole plan in a sheet, the
// card here is all there is, so the title isn't cut short and its line
// leaves the body wherever it was.
function titleLine(lines: string[]): number {
  const heading = lines.findIndex((l) => l.trim().startsWith('#'));
  return heading >= 0 ? heading : lines.findIndex((l) => l.trim());
}

// The plan's title, without Markdown marks.
export function planTitle(text: string): string {
  const lines = text.split('\n');
  const at = titleLine(lines);
  const bare = at >= 0 ? lines[at]!.trim().replace(/^#+/, '').trim().replaceAll('**', '').replaceAll('`', '') : '';
  return bare || 'Plan';
}

// The plan without its title line, for the steps under it.
export function planBody(text: string): string {
  const lines = text.split('\n');
  const at = titleLine(lines);
  // The title line, and the blank line after it when there's one before it too.
  if (at >= 0) lines.splice(at, at > 0 && !lines[at - 1]!.trim() && !lines[at + 1]?.trim() ? 2 : 1);
  return lines.join('\n').trim();
}

// Where a plan is, as the Mac's card has it (Plans.status in ThreadbearKit):
// what its row says became of it (planDecision, API 76), or sent back by a
// newer plan, else 'waiting', which the card words for whoever's reading.
// Undefined for a decision this page doesn't know.
export function planStatus(plan: { seq: number; planDecision?: string }, rows: readonly { seq: number; plan?: boolean }[]): 'Approved' | 'Sent back' | 'waiting' | undefined {
  if (plan.planDecision === 'go') return 'Approved';
  if (plan.planDecision === 'revise') return 'Sent back';
  if (plan.planDecision !== undefined) return undefined;
  return rows.some((r) => r.plan && r.seq > plan.seq) ? 'Sent back' : 'waiting';
}
