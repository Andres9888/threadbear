// A question card's answers as phone:answer takes them, keyed by the question's
// text. Convex refuses some texts as a field name (a line break, anything past
// plain ASCII such as a curly quote), so those go by their number, which the
// runner takes too (matchAnswers). One whose number is
// another question's text is left out rather than given to it. Android's and iPhone's Answers.forWire
// and the runner's wireAnswers match.
const FIELD_NAME = /^(?!\$)[ -~]{1,1024}$/;

export function answersForWire(questions: { question: string }[], picks: Record<string, string[]>): Record<string, string> {
  const out: Record<string, string> = {};
  questions.forEach(({ question }, i) => {
    const picked = picks[question];
    // Several picks go in one comma-joined string, as the Mac app sends them.
    const key = FIELD_NAME.test(question) ? question : String(i);
    if (picked?.length && (key === question || !questions.some((q) => q.question === key))) out[key] = picked.join(', ');
  });
  return out;
}

/** The answers in one line for the transcript, in the questions' order: an object lists its number keys first. */
export const answersLine = (questions: { question: string }[], picks: Record<string, string[]>): string =>
  questions.flatMap(({ question }) => (picks[question]?.length ? [picks[question].join(', ')] : [])).join('; ');
