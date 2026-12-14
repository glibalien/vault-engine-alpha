import { describe, expect, it } from 'vitest';
import {
  DRAWN_CHART_MARK, HOME_CHART_ROWS, RELATIONSHIP_CHART_EDGES, TIMELINE_CHART_ROWS, openTimeline, relationshipChartsAsBlocks, takeRelationshipBlocks,
  timelineChart, timelineEntries, upcomingChart, withoutDrawnCharts, withPageChart, withRelationshipChart, withTimelineChart, withUpcomingChart,
} from '../src/page-charts.js';
import { pageNarrativeContext } from '../src/page-markdown.js';
import type { TimelineItem } from '../src/types.js';

const TODAY = '2026-12-01';

function chartLines(chart: string | null): string[] {
  expect(chart).not.toBeNull();
  return chart!.split('\n');
}

describe('timelineEntries', () => {
  it('reads each shape a timeline page writes its dated entries in', () => {
    const body = [
      '## Upcoming',
      '',
      '- **2026-12-14 2:00 PM ET (agreed).** Tech overview with [[Acme Corp|Acme]], organized by [[Dana Whitfield]] (with three others).',
      '- **2026-12-11** (Agreed, placeholder): Due date for scoping the Northwind integration',
      '- **Mon 2026-12-07 (proposed)** — Kickoff dry run',
      '',
      '## Recent',
      '',
      '- **2026-11-10/11 — Decision to stay remote (agreed).** Dana noted she does not travel on Fridays.',
      '- **2026-11-05** — Line up a security reviewer. (Occurred)',
      '- **2026-10-29** `[occurred]`: Kickoff call',
      '- **2026-10-23 to 2026-10-27 (occurred).** Dana in New York',
      '- 2026-10-20 9:30–10:00 AM ET: Internal prep (occurred)',
      '- **2026-10-19** **[Occurred]]**: Dana emailed Lee to reopen contact',
      '  - *Note: a sub-bullet is detail, not an entry.*',
      '',
      '## Earlier',
      '',
      '- **April 16, 2026** (Occurred): Contract signed',
      '- **2026-03-02**: First call',
    ].join('\n');
    expect(timelineEntries(body)).toEqual([
      { section: 'Upcoming', start: '2026-12-14', end: null, status: 'agreed', label: 'Tech overview with Acme, organized by Dana Whitfield' },
      { section: 'Upcoming', start: '2026-12-11', end: null, status: 'agreed', label: 'Due date for scoping the Northwind integration' },
      { section: 'Upcoming', start: '2026-12-07', end: null, status: 'proposed', label: 'Kickoff dry run' },
      { section: 'Recent', start: '2026-11-10', end: '2026-11-11', status: 'agreed', label: 'Decision to stay remote' },
      { section: 'Recent', start: '2026-11-05', end: null, status: 'occurred', label: 'Line up a security reviewer' },
      { section: 'Recent', start: '2026-10-29', end: null, status: 'occurred', label: 'Kickoff call' },
      { section: 'Recent', start: '2026-10-23', end: '2026-10-27', status: 'occurred', label: 'Dana in New York' },
      { section: 'Recent', start: '2026-10-20', end: null, status: 'occurred', label: 'Internal prep' },
      { section: 'Recent', start: '2026-10-19', end: null, status: 'occurred', label: 'Dana emailed Lee to reopen contact' },
      { section: 'Earlier', start: '2026-04-16', end: null, status: 'occurred', label: 'Contract signed' },
      { section: 'Earlier', start: '2026-03-02', end: null, status: null, label: 'First call' },
    ]);
  });

  it('leaves out entries with no full date, impossible dates, and the rules section', () => {
    const body = [
      '## Upcoming',
      '- **12/8**: Pilot review (agreed)',
      '- **Early December** (target): Launch',
      '- **2026-11** (target): Month only',
      '- **2026-02-30 (proposed).** No such day',
      '- **2026-11-05 - 12 people attended (occurred).** A day, not a span',
      '',
      '## Rules on what to say',
      '- Pilot details are internal only. <!-- memory:12 -->',
    ].join('\n');
    expect(timelineEntries(body)).toEqual([
      { section: 'Upcoming', start: '2026-11-05', end: null, status: 'occurred', label: '12 people attended' },
    ]);
  });

  it('ignores dates inside code blocks and headings', () => {
    const body = '## Upcoming\n\n```\n- **2026-12-14 (agreed).** In a code block\n```\n\n### 2026-12-15\n\nText.';
    expect(timelineEntries(body)).toEqual([]);
  });
});

describe('timelineChart', () => {
  it('draws a gantt chart grouped by the page headings, with statuses as task states', () => {
    const lines = chartLines(timelineChart([
      { section: 'Upcoming', start: '2026-12-14', end: null, status: 'agreed', label: 'Tech overview' },
      { section: 'Upcoming', start: '2026-12-10', end: null, status: 'proposed', label: 'Follow-up' },
      { section: 'Recent', start: '2026-11-20', end: null, status: 'overdue', label: 'Data due' },
      { section: 'Recent', start: '2026-11-02', end: '2026-11-06', status: 'occurred', label: 'Onsite week' },
      { section: 'Recent', start: '2026-10-30', end: null, status: 'cancelled', label: 'Demo' },
    ], TODAY));
    expect(lines).toEqual([
      '```mermaid',
      `${DRAWN_CHART_MARK} drawn from this page's dated entries at each build; edit the entries, not this chart`,
      'gantt',
      '  dateFormat YYYY-MM-DD',
      '  axisFormat %b %d',
      '  section Upcoming',
      '  Tech overview :active, milestone, 2026-12-14, 0d',
      '  Follow-up :milestone, 2026-12-10, 0d',
      '  section Recent',
      '  Data due :crit, milestone, 2026-11-20, 0d',
      '  Onsite week :done, 2026-11-02, 5d',
      '  Demo (cancelled) :milestone, 2026-10-30, 0d',
      '```',
    ]);
  });

  it('needs two entries', () => {
    expect(timelineChart([{ section: null, start: '2026-12-14', end: null, status: null, label: 'One' }], TODAY)).toBeNull();
    expect(timelineChart([], TODAY)).toBeNull();
  });

  it('keeps the entries nearest the day it is drawn, in page order', () => {
    const entries = Array.from({ length: TIMELINE_CHART_ROWS + 5 }, (_, i) => ({
      section: 'Earlier', start: `2026-${String(12 - Math.floor(i / 28)).padStart(2, '0')}-${String(28 - (i % 28)).padStart(2, '0')}`,
      end: null, status: 'occurred', label: `Event ${i}`,
    }));
    const tasks = chartLines(timelineChart(entries, '2026-12-28')).filter(line => line.includes('Event'));
    expect(tasks).toHaveLength(TIMELINE_CHART_ROWS);
    expect(tasks[0]).toContain('Event 0 ');
    expect(tasks.at(-1)).toContain(`Event ${TIMELINE_CHART_ROWS - 1} `);
  });

  it('writes labels Mermaid reads as plain words', () => {
    const lines = chartLines(timelineChart([
      { section: 'Next: soon', start: '2026-12-14', end: null, status: null, label: 'Sync: Q4 plan; #2 of 3 at 50%' },
      { section: 'Next: soon', start: '2026-12-15', end: null, status: null, label: 'Section 3 review' },
      { section: 'Next: soon', start: '2026-12-16', end: null, status: null, label: 'title page proof' },
    ], TODAY));
    expect(lines).toContain('  section Next – soon');
    expect(lines).toContain('  Sync – Q4 plan, 2 of 3 at 50 :milestone, 2026-12-14, 0d');
    expect(lines).toContain('  ​Section 3 review :milestone, 2026-12-15, 0d');
    expect(lines).toContain('  ​title page proof :milestone, 2026-12-16, 0d');
  });

  it('marks months with their year when a chart spans most of one', () => {
    const lines = chartLines(timelineChart([
      { section: null, start: '2025-12-01', end: null, status: null, label: 'Start' },
      { section: null, start: '2026-12-01', end: null, status: null, label: 'End' },
    ], TODAY));
    expect(lines).toContain('  axisFormat %b %Y');
  });
});

describe('withTimelineChart', () => {
  const page = [
    '# Pilot Timeline',
    '',
    'Dated events of the pilot.',
    '',
    '## Upcoming',
    '',
    '- **2026-12-14 (agreed).** Tech overview',
    '',
    '## Recent',
    '',
    '- **2026-11-20 (occurred).** Kickoff',
    '',
  ].join('\n');

  it('puts the chart before the first section', () => {
    const charted = withTimelineChart(page, TODAY);
    const chartAt = charted.indexOf('```mermaid');
    expect(chartAt).toBeGreaterThan(charted.indexOf('Dated events of the pilot.'));
    expect(chartAt).toBeLessThan(charted.indexOf('## Upcoming'));
    expect(charted.startsWith('# Pilot Timeline\n\nDated events of the pilot.\n\n```mermaid\n')).toBe(true);
    expect(withoutDrawnCharts(charted)).toBe(page);
  });

  it('replaces the chart drawn before, so drawing again changes nothing', () => {
    const once = withTimelineChart(page, TODAY);
    expect(withTimelineChart(once, TODAY)).toBe(once);
    const edited = once.replace('(occurred).** Kickoff', '(occurred).** Kickoff call');
    expect(withTimelineChart(edited, TODAY).match(/```mermaid/g)).toHaveLength(1);
    expect(withTimelineChart(edited, TODAY)).toContain('  Kickoff call :done, milestone, 2026-11-20, 0d');
  });

  it('puts the chart first when the page opens with a section, and last when it has none', () => {
    const sectionFirst = '## Upcoming\n\n- **2026-12-14 (agreed).** A\n- **2026-12-15 (agreed).** B\n';
    expect(withTimelineChart(sectionFirst, TODAY).startsWith('```mermaid\n')).toBe(true);
    const flat = 'Events.\n\n- **2026-12-14 (agreed).** A\n- **2026-12-15 (agreed).** B';
    expect(withTimelineChart(flat, TODAY).trimEnd().endsWith('```')).toBe(true);
  });

  it('leaves a page with fewer than two dated entries without a chart, and takes an old chart away', () => {
    const one = '## Upcoming\n\n- **2026-12-14 (agreed).** A\n';
    expect(withTimelineChart(one, TODAY)).toBe(one);
    const old = withTimelineChart(page, TODAY);
    const shrunk = old.replace('- **2026-11-20 (occurred).** Kickoff\n', '');
    expect(withTimelineChart(shrunk, TODAY)).not.toContain('```mermaid');
  });
});

describe('withoutDrawnCharts', () => {
  it('keeps Mermaid blocks someone else wrote', () => {
    const own = '```mermaid\nflowchart LR\n  A --> B\n```';
    const text = `Intro.\n\n${own}\n\nMore.\n`;
    expect(withoutDrawnCharts(text)).toBe(text);
    const drawn = `\`\`\`mermaid\n${DRAWN_CHART_MARK} x\ngantt\n\`\`\``;
    expect(withoutDrawnCharts(`Intro.\n\n${drawn}\n\n${own}\n\nMore.\n`)).toBe(text);
    expect(withoutDrawnCharts(`Intro.\n\n${drawn}\n`)).toBe('Intro.\n');
    expect(withoutDrawnCharts(`Intro.\n\n${drawn}`)).toBe('Intro.');
  });
});

describe('upcomingChart', () => {
  const items: TimelineItem[] = [
    { id: 'm0', title: '2026-11-20 Old sync', date: '2026-11-20', type: 'meeting' },
    { id: 't1', title: 'Send the revised deck', date: '2026-12-03', type: 'task' },
    { id: 'm1', title: '2026-12-02 - Weekly sync', date: '2026-12-02T15:00:00', type: 'meeting' },
    { id: 'm2', title: 'Pilot review: [[Acme Corp|Acme]]', date: '2026-12-01', type: 'meeting' },
    { id: 't2', title: 'No date', date: 'soon', type: 'task' },
  ];

  it('shows meetings and due dates from today on, soonest first', () => {
    expect(chartLines(upcomingChart(items, TODAY)).slice(2)).toEqual([
      'gantt',
      '  dateFormat YYYY-MM-DD',
      '  axisFormat %b %d',
      '  section Meetings',
      '  Pilot review – Acme :milestone, 2026-12-01, 0d',
      '  Weekly sync :milestone, 2026-12-02, 0d',
      '  section Due',
      '  Send the revised deck :milestone, 2026-12-03, 0d',
      '```',
    ]);
  });

  it('needs two coming items and keeps the soonest', () => {
    expect(upcomingChart(items.slice(0, 2), TODAY)).toBeNull();
    const many = Array.from({ length: HOME_CHART_ROWS + 3 }, (_, i): TimelineItem => ({
      id: `t${i}`, title: `Task ${i}`, date: `2026-12-${String(i + 2).padStart(2, '0')}`, type: 'task' }));
    const rows = chartLines(upcomingChart(many, TODAY)).filter(line => line.includes(':milestone'));
    expect(rows).toHaveLength(HOME_CHART_ROWS);
    expect(rows.at(-1)).toContain(`Task ${HOME_CHART_ROWS - 1} `);
  });

  it('goes after the Now text, replacing one drawn before', () => {
    const now = withUpcomingChart('The pilot is on track.', items, TODAY);
    expect(now.startsWith('The pilot is on track.\n\n```mermaid\n')).toBe(true);
    expect(withUpcomingChart(now, items, TODAY)).toBe(now);
    expect(withUpcomingChart(now, [], TODAY)).toBe('The pilot is on track.');
  });
});

describe('withTimelineChart and a chart of the page\'s own', () => {
  it('draws none beside a Mermaid chart the writer drew', () => {
    const page = '## Upcoming\n\n```mermaid\ngantt\n  A :milestone, 2026-12-14, 0d\n```\n\n- **2026-12-14 (agreed).** A\n- **2026-12-15 (agreed).** B\n';
    expect(withTimelineChart(page, TODAY)).toBe(page);
  });
});

describe('withRelationshipChart', () => {
  const map = [
    '## People',
    '',
    '- **[[Dana Whitfield]]** — Account lead at [[Acme Corp|Acme]].',
    '- **Lee Park** — Acme\'s IT lead.',
    '- **[[Priya Raman]]** — Covers for Dana.',
    '',
    '## Relationships',
    '',
    '- Dana owns the Acme relationship; Priya covers for her.',
    '',
    '```relationships',
    '[[Dana Whitfield]] | owns the relationship with | Acme',
    'Priya Raman | covers for | Dana Whitfield',
    'Lee Park | reports to | Sam Ortiz',
    'Priya Raman | covers for | Dana Whitfield',
    'not a relationship line',
    '```',
  ].join('\n');

  it('draws the stated relationships between names on the page under Relationships, and takes the block out', () => {
    const drawn = withRelationshipChart(map);
    expect(drawn).not.toContain('```relationships');
    expect(drawn).toContain([
      '## Relationships', '', '```mermaid',
      `${DRAWN_CHART_MARK} drawn from the relationships the sources state, at each build; edit the page, not this chart`,
      'flowchart LR', '  n1["Dana Whitfield"]', '  n2["Acme"]', '  n3["Priya Raman"]',
      '  n1 -->|"owns the relationship with"| n2', '  n3 -->|"covers for"| n1', '```', '',
      '- Dana owns the Acme relationship; Priya covers for her.',
    ].join('\n'));
    // Sam Ortiz is on no line of the page: that relationship is left out.
    expect(drawn).not.toContain('Sam Ortiz');
  });

  it('gives the drawn relationships back to the page\'s writer as the block, and draws the same chart from it', () => {
    const drawn = withRelationshipChart(map);
    const forWriter = relationshipChartsAsBlocks(drawn);
    expect(forWriter).toContain('```relationships\nDana Whitfield | owns the relationship with | Acme\nPriya Raman | covers for | Dana Whitfield\n```');
    expect(withRelationshipChart(forWriter)).toBe(drawn);
    expect(pageNarrativeContext(drawn, true)).toContain('```relationships');
    expect(pageNarrativeContext(drawn)).not.toContain('```');
  });

  it('needs two relationships, keeps at most the chart\'s share, and leaves a chart of the page\'s own alone', () => {
    const one = '## People\n\n- Dana\n- Lee\n\n```relationships\nDana | works with | Lee\n```\n';
    expect(withRelationshipChart(one)).toBe('## People\n\n- Dana\n- Lee\n');
    const names = Array.from({ length: RELATIONSHIP_CHART_EDGES + 4 }, (_, i) => `Person ${String.fromCharCode(65 + i)}`);
    const many = `${names.join(', ')}.\n\n\`\`\`relationships\n${names.slice(1).map(name => `Person A | works with | ${name}`).join('\n')}\n\`\`\``;
    expect(withRelationshipChart(many).match(/-->/g)).toHaveLength(RELATIONSHIP_CHART_EDGES);
    const own = '## Relationships\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\nDana, Lee, Priya.\n\n```relationships\nDana | a | Lee\nLee | b | Priya\n```';
    expect(withRelationshipChart(own)).toBe('## Relationships\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\nDana, Lee, Priya.');
  });

  it('puts the chart at the end of a page with no Relationships section', () => {
    const flat = 'Dana and Lee work together; Priya joins.\n\n```relationships\nDana | works with | Lee\nPriya | joins | Lee\n```\n';
    expect(withRelationshipChart(flat).startsWith('Dana and Lee work together; Priya joins.\n\n```mermaid\n')).toBe(true);
  });

  it('writes quotes, pipes and tags in names as plain words', () => {
    const page = 'Dana "DJ" Whitfield and Acme <b>Labs</b> work together; Lee too.\n\n```relationships\nDana "DJ" Whitfield | works with | Acme <b>Labs</b>\nLee | helps | Dana "DJ" Whitfield\n```';
    const drawn = withRelationshipChart(page);
    expect(drawn).toContain(`  n1["Dana 'DJ' Whitfield"]`);
    expect(drawn).toContain('  n2["Acme Labs"]');
  });
});

describe('withPageChart', () => {
  it('takes a relationships block off a page of any other kind', () => {
    const body = 'Text.\n\n```relationships\nDana | works with | Lee\n```\n';
    expect(withPageChart(body, 'workstream', TODAY)).toBe('Text.\n');
    expect(takeRelationshipBlocks('No block.').text).toBe('No block.');
  });
});

describe('Windows line ends', () => {
  it('finds a drawn chart and a relationships block either way', () => {
    const drawn = withTimelineChart('## Upcoming\n\n- **2026-12-14 (agreed).** A\n- **2026-12-15 (agreed).** B\n', TODAY).replace(/\n/g, '\r\n');
    expect(withoutDrawnCharts(drawn)).toBe('## Upcoming\n\n- **2026-12-14 (agreed).** A\n- **2026-12-15 (agreed).** B\n');
    const block = 'Dana, Lee and Priya.\r\n\r\n```relationships\r\nDana | works with | Lee\r\nPriya | helps | Dana\r\n```\r\n';
    expect(withRelationshipChart(block)).toContain('flowchart LR');
    expect(withRelationshipChart(block)).not.toContain('```relationships');
  });
});

describe('Codex findings on #830', () => {
  it('leaves done tasks out of what a home charts as coming', () => {
    const timeline: TimelineItem[] = [
      { id: 't-done', title: 'Send deck', date: '2026-12-05', type: 'task' },
      { id: 't-open', title: 'Book review', date: '2026-12-06', type: 'task' },
      { id: 'm1', title: 'Weekly sync', date: '2026-12-07', type: 'meeting' },
    ];
    expect(openTimeline({ signals_detail: { timeline }, tasks: { done_recent: [{ id: 't-done' }], open: [{ id: 't-open' }] } })
      .map(item => item.id)).toEqual(['t-open', 'm1']);
    expect(openTimeline({})).toEqual([]);
  });

  it('reads an aliased link as one name in a relationship line', () => {
    const page = '[[People/Dana Whitfield|Dana Whitfield]], [[Lee Park]] and Priya.\n\n```relationships\n'
      + '[[People/Dana Whitfield|Dana Whitfield]] | works with | [[Lee Park|Lee Park]]\nPriya | covers for | [[People/Dana Whitfield|Dana Whitfield]]\n```';
    const drawn = withRelationshipChart(page);
    expect(drawn).toContain('  n1["Dana Whitfield"]');
    expect(drawn.match(/-->/g)).toHaveLength(2);
  });

  it('gives a stakeholder map saved with Windows line ends its relationships back', () => {
    const drawn = withRelationshipChart('Dana, Lee and Priya.\n\n```relationships\nDana | works with | Lee\nPriya | helps | Dana\n```\n');
    const forWriter = pageNarrativeContext(`<!-- ve:managed:Summary -->\n${drawn}<!-- /ve:managed:Summary -->`.replace(/\n/g, '\r\n'), true);
    expect(forWriter).toContain('```relationships\nDana | works with | Lee\nPriya | helps | Dana\n```');
  });
});
