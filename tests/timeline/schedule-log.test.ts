import { describe, expect, it } from 'vitest';
import { formatScheduleText, parseScheduleLog, parseScheduleText, type ScheduleChange } from '../../src/core/schedule-log';
import { logLine } from '../../src/core/writes';

describe('parseScheduleText', () => {
  it('reads the plan\'s example lines', () => {
    expect(parseScheduleText('2026-12-06', 'Rescheduled +3w (moved): started 2026-06-01 → 2026-06-22.')).toEqual({
      date: '2026-12-06', kind: 'moved', delta: 21, from: { started: '2026-06-01' }, to: { started: '2026-06-22' }, cause: null, status: null,
    });
    expect(parseScheduleText('2026-12-06', 'Rescheduled +3w (cascade from [[B-3 Sell pottery at weekend markets]]): started 2027-01-18 → 2027-02-08.')).toMatchObject({
      kind: 'cascade', delta: 21, cause: 'B-3 Sell pottery at weekend markets', from: { started: '2027-01-18' }, to: { started: '2027-02-08' },
    });
    expect(parseScheduleText('2026-12-06', 'Estimate 28w → 30w.')).toMatchObject({ kind: 'estimate', from: { estimate: '28w' }, to: { estimate: '30w' } });
    expect(parseScheduleText('2026-12-06', 'Moved alone −1w: started 2026-06-22 → 2026-06-15.')).toMatchObject({ kind: 'alone', delta: -7 });
    expect(parseScheduleText('2026-12-06', 'Reschedule undone.')).toMatchObject({ kind: 'undone' });
  });

  it('reads a deadline set on purpose, status lines, and an estimate changed with a move', () => {
    expect(parseScheduleText('2026-12-06', 'Deadline 2026-12-01 → 2027-01-15.')).toMatchObject({ kind: 'deadline', from: { deadline: '2026-12-01' }, to: { deadline: '2027-01-15' } });
    expect(parseScheduleText('2026-11-20', 'Killed. Activating [[B-2 Apply for a digital nomad visa]].')).toMatchObject({ kind: 'status', status: 'killed' });
    expect(parseScheduleText('2026-11-20', 'Won.')).toMatchObject({ kind: 'status', status: 'won' });
    expect(parseScheduleText('2026-12-06', 'Rescheduled +1w (moved): started 2026-06-01 → 2026-06-08. Estimate 6w → 8w.')).toMatchObject({
      from: { started: '2026-06-01', estimate: '6w' }, to: { started: '2026-06-08', estimate: '8w' },
    });
  });

  it('leaves other log text alone', () => {
    for (const text of ['Talked to the landlord.', 'Rescheduled the call', 'Estimate unclear.', 'Wondering about kilns.']) {
      expect(parseScheduleText('2026-12-06', text)).toBeNull();
    }
  });
});

describe('formatScheduleText', () => {
  const changes: ScheduleChange[] = [
    { kind: 'moved', delta: 21, from: { started: '2026-06-01' }, to: { started: '2026-06-22' }, cause: null, status: null },
    { kind: 'cascade', delta: 21, from: { started: '2027-01-18' }, to: { started: '2027-02-08' }, cause: 'B-3 Sell pottery at weekend markets', status: null },
    { kind: 'alone', delta: -7, from: { started: '2026-06-22', estimate: '6w' }, to: { started: '2026-06-15', estimate: '7w' }, cause: null, status: null },
    { kind: 'estimate', delta: null, from: { estimate: '28w' }, to: { estimate: '30w' }, cause: null, status: null },
    { kind: 'deadline', delta: null, from: { deadline: '2026-12-01' }, to: { deadline: '2027-01-15' }, cause: null, status: null },
    { kind: 'undone', delta: null, from: {}, to: {}, cause: null, status: null },
  ];

  it('writes exactly the plan\'s text', () => {
    expect(changes.map(formatScheduleText)).toEqual([
      'Rescheduled +3w (moved): started 2026-06-01 → 2026-06-22.',
      'Rescheduled +3w (cascade from [[B-3 Sell pottery at weekend markets]]): started 2027-01-18 → 2027-02-08.',
      'Moved alone −1w: started 2026-06-22 → 2026-06-15. Estimate 6w → 7w.',
      'Estimate 28w → 30w.',
      'Deadline 2026-12-01 → 2027-01-15.',
      'Reschedule undone.',
    ]);
  });

  it('reads back to the same change', () => {
    for (const change of changes) expect(parseScheduleText('2026-12-06', formatScheduleText(change))).toEqual({ date: '2026-12-06', ...change });
  });
});

describe('parseScheduleLog', () => {
  it('reads the schedule lines under ## Log, in order, and nothing outside it', () => {
    const body = [
      '## Expected Result',
      '- 2026-01-01: Rescheduled +1w (moved): started 2026-01-01 → 2026-01-08.',
      '',
      '## Log',
      logLine('2026-07-05', 'Created.'),
      logLine('2026-08-01', formatScheduleText(changes0())),
      logLine('2026-09-01', 'Estimate 6w → 8w.'),
      '',
      '## Notes',
      '- 2026-09-02: Won.',
    ].join('\n');
    expect(parseScheduleLog(body).map((e) => `${e.date} ${e.kind}`)).toEqual(['2026-08-01 moved', '2026-09-01 estimate']);
    expect(parseScheduleLog('no log here')).toEqual([]);
  });
});

function changes0(): ScheduleChange {
  return { kind: 'moved', delta: 7, from: { started: '2026-07-05' }, to: { started: '2026-07-12' }, cause: null, status: null };
}
