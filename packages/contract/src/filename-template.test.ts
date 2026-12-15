import { describe, expect, it } from 'vitest';
import { fillFilenameTemplate, missingTemplateNames } from './filename-template.js';

describe('fillFilenameTemplate (#845)', () => {
  it('fills the title, the day and text fields', () => {
    expect(fillFilenameTemplate('{date} - {title}.md', 'Standup', {}, '2026-03-09')).toBe('2026-03-09 - Standup.md');
    expect(fillFilenameTemplate('{client} - {title}.md', 'Kickoff', { client: 'Acme', count: 3 }, '2026-03-09')).toBe('Acme - Kickoff.md');
  });

  it('is null when it names something with no text value', () => {
    expect(fillFilenameTemplate('{client} - {title}.md', 'Kickoff', {}, '2026-03-09')).toBeNull();
    expect(fillFilenameTemplate('{count}.md', 'Kickoff', { count: 3 }, '2026-03-09')).toBeNull();
    expect(fillFilenameTemplate('{constructor}.md', 'Kickoff', {}, '2026-03-09')).toBeNull();
  });

  it('writes a value as it is, `$` patterns and braces included, and never reads it as the template', () => {
    expect(fillFilenameTemplate('{title}.md', 'Pay $& and $1', {}, '2026-03-09')).toBe('Pay $& and $1.md');
    expect(fillFilenameTemplate('{title} {date}.md', 'Plan {date}', {}, '2026-03-09')).toBe('Plan {date} 2026-03-09.md');
  });

  it('takes a field named like an Object property as a field', () => {
    expect(fillFilenameTemplate('{constructor}.md', 'Title', Object.fromEntries([['constructor', 'Own name']]), '2026-03-09')).toBe('Own name.md');
    expect(fillFilenameTemplate('{__proto__}.md', 'Title', Object.fromEntries([['__proto__', 'Odd']]), '2026-03-09')).toBe('Odd.md');
  });
});

describe('missingTemplateNames (#845)', () => {
  it('names the fields a template needs and the task lacks, once each', () => {
    expect(missingTemplateNames('{client} - {title} - {client} {date}.md', {})).toEqual(['client']);
    expect(missingTemplateNames('{client} - {title}.md', { client: 'Acme' })).toEqual([]);
    expect(missingTemplateNames('{count}.md', { count: 3 })).toEqual(['count']);
  });
});
