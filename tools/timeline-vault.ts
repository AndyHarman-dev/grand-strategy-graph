/**
 * A small synthetic vault in schema v2 for the timeline (plan `2026-12-06-strategy-timeline.md`, T3/T4): dated bets
 * that show every case the timeline draws. It is separate from `test-vault/` on purpose, so the migration goldens, the
 * migrated-vault tests and the graph's screenshots don't change. The dev page loads it with `?vault=timeline`; pin
 * `?today=2026-12-01` to see it as the tests do.
 *
 * What each note is for:
 * - FP-1 route: B-1 won with `ended`; M-1 derived from B-1; B-2 starts from M-1; B-3 extended (its earlier deadline is in
 *   its log); B-4 runs parallel to B-3 and is planned past its deadline; M-2 needs B-2 and B-3.
 * - FP-2 route: B-5 → B-6, which started before B-5 ends (flagged); B-7 dormant and undated after B-6; B-8 killed with
 *   no `ended` (its `Killed.` log line, else the deadline); M-3 dated by `target` alone; A-1 marks B-6 at its verify-by.
 * - No route: B-9, active with no `started` (unscheduled, smell).
 * Pure: no file system.
 */
import { GSMAP_PATH, emptyGsMap, serializeGsMap } from '../src/core/gsmap';

const yamlValue = (v: unknown) =>
  Array.isArray(v) ? '\n' + v.map((x) => `  - "${x}"`).join('\n') : v === null ? '' : typeof v === 'string' && v.startsWith('[[') ? ` "${v}"` : ` ${v}`;
const note = (frontmatter: Record<string, unknown>, log: string[] = []) =>
  `---\n${Object.entries(frontmatter).map(([k, v]) => `${k}:${yamlValue(v)}`).join('\n')}\n---\n\n## Log\n${log.map((l) => `- ${l}`).join('\n')}\n`;

const FP1 = 'FP-1 Live in Portugal';
const FP2 = 'FP-2 Own a ceramics studio';
const B = {
  1: 'B-1 Get a D7 visa',
  2: 'B-2 Learn Portuguese to B1',
  3: 'B-3 Find a flat in Lisbon',
  4: 'B-4 Register as a freelancer',
  5: 'B-5 Sell pottery at weekend markets',
  6: 'B-6 Save 20000 for kiln and lease',
  7: 'B-7 Lease a studio',
  8: 'B-8 Online ceramics course',
  9: 'B-9 Part-time barista job',
};
const M = { 1: 'M-1 Residence permit granted', 2: 'M-2 Settled in Lisbon', 3: 'M-3 First market season' };
const A = { 1: 'A-1 Rent stays under 1200', 2: 'A-2 D7 accepts freelance income' };
const l = (name: string) => `[[${name}]]`;

export function timelineVault(): Record<string, string> {
  const bet = (name: string, fm: Record<string, unknown>, log: string[] = []): [string, string] => [
    `Strategy/Bets/${name}.md`,
    note({ id: name.split(' ')[0], type: 'bet', ...fm }, ['2026-01-05: created', ...log]),
  ];
  const milestone = (name: string, fm: Record<string, unknown>): [string, string] => [
    `Strategy/Milestones/${name}.md`,
    note({ id: name.split(' ')[0], type: 'milestone', status: 'open', ...fm }),
  ];
  const entries: [string, string][] = [
    [`Strategy/Fixed Points/${FP1}.md`, note({ id: 'FP-1', type: 'fixed-point' })],
    [`Strategy/Fixed Points/${FP2}.md`, note({ id: 'FP-2', type: 'fixed-point' })],
    ['Strategy/Current Position.md', note({ id: 'CP', type: 'current-position' })],
    bet(B[1], { status: 'won', started: '2026-03-02', estimate: '16w', ended: '2026-06-20', deadline: '2026-07-01', serves: [l(FP1)], assumptions: [l(A[2])] }, ['2026-06-20: Won.']),
    milestone(M[1], { requires: [l(B[1])], serves: [l(FP1), l(B[2])] }),
    bet(B[2], { status: 'active', started: '2026-07-06', estimate: '25w', deadline: '2026-12-31', serves: [l(FP1), l(M[2])], requires: [l(M[1])] }),
    bet(B[3], { status: 'extended', started: '2026-09-01', estimate: '10w', deadline: '2027-01-15', serves: [l(FP1), l(M[2])] }, ['2026-11-01: Deadline 2026-11-15 → 2027-01-15.']),
    bet(B[4], { status: 'active', started: '2026-10-05', estimate: '8w', deadline: '2026-11-20', serves: [l(FP1)] }),
    milestone(M[2], { requires: [l(B[2]), l(B[3])], serves: [l(FP1)] }),
    bet(B[5], { status: 'active', started: '2026-09-07', estimate: '12w', deadline: '2026-12-15', serves: [l(B[6])] }),
    bet(B[6], { status: 'active', started: '2026-11-02', estimate: '30w', deadline: '2027-06-30', serves: [l(FP2)], requires: [l(B[5])], next: l(B[7]), assumptions: [l(A[1])] }),
    bet(B[7], { status: 'dormant', started: null, deadline: null, serves: [l(FP2)], requires: [l(B[6])] }),
    bet(B[8], { status: 'killed', started: '2026-04-01', estimate: '8w', deadline: '2026-06-01', serves: [l(FP2)] }, ['2026-05-10: Killed.']),
    milestone(M[3], { target: '2027-04-01', serves: [l(FP2)] }),
    bet(B[9], { status: 'active', started: null, deadline: null }),
    [`Strategy/Assumptions/${A[1]}.md`, note({ id: 'A-1', type: 'assumption', status: 'unverified', 'verify-by': '2027-01-31' })],
    [`Strategy/Assumptions/${A[2]}.md`, note({ id: 'A-2', type: 'assumption', status: 'confirmed', 'verify-by': '2026-05-01' })],
    [GSMAP_PATH, serializeGsMap(emptyGsMap())],
  ];
  return Object.fromEntries(entries);
}
