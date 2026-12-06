import { describe, expect, it } from 'vitest';
import { readStatedTime, statedTimesIn, yearsIn } from './stated-time.js';

describe('readStatedTime (#773)', () => {
  it('reads a year, a month or a day as its period, keeping the wording', () => {
    expect(readStatedTime('2014')).toEqual({ wording: '2014', day: '2014-01-01', end: '2015-01-01' });
    expect(readStatedTime(' early  2018 ')).toEqual({ wording: 'early 2018', day: '2018-01-01', end: '2019-01-01' });
    expect(readStatedTime('mid-2018')).toMatchObject({ day: '2018-01-01', end: '2019-01-01' });
    expect(readStatedTime('July 2013')).toEqual({ wording: 'July 2013', day: '2013-07-01', end: '2013-08-01' });
    expect(readStatedTime('Dec 2019')).toMatchObject({ day: '2019-12-01', end: '2020-01-01' });
    expect(readStatedTime('March 5, 2014')).toMatchObject({ day: '2014-03-05', end: '2014-03-06' });
    expect(readStatedTime('5th March 2014')).toMatchObject({ day: '2014-03-05', end: '2014-03-06' });
    expect(readStatedTime('2014-03')).toMatchObject({ day: '2014-03-01', end: '2014-04-01' });
    expect(readStatedTime('2014-12-31')).toMatchObject({ day: '2014-12-31', end: '2015-01-01' });
  });

  it('reads nothing else', () => {
    for (const text of ['', 'spring 2018', 'Q3 2020', 'recently', '2014-02-30', '2014-13', '1850', 'in 2014', '2014 and 2015', 'x'.repeat(41)]) {
      expect(readStatedTime(text)).toBeNull();
    }
  });
});

describe('statedTimesIn (#773)', () => {
  const words = (text: string) => statedTimesIn(text).map(t => t.wording);

  it('finds a time after a preposition', () => {
    expect(words('As of 2020, Avery\'s team tracked its work in Trello.')).toEqual(['2020']);
    expect(words('Avery worked in pre-sales at Northwind until early 2018.')).toEqual(['early 2018']);
    expect(words('Dana joined Contoso in July 2013 as a solutions engineer.')).toEqual(['July 2013']);
    expect(words('Lee moved to Denver in 2014 and still lives there')).toEqual(['2014']);
    expect(words('In mid-2019 the team switched to Linear')).toEqual(['mid-2019']);
  });

  it('lists each time once, so a caller can tell one from several', () => {
    expect(words('Worked at Northwind from 2014 until 2018.')).toEqual(['2014', '2018']);
    expect(words('In 2014 Avery moved; as of 2014 Avery rents.')).toEqual(['2014']);
  });

  it('lists every year a text names, so a range reads as several (Codex, #801)', () => {
    expect(yearsIn('Worked at Northwind from 2014 to 2018.')).toEqual([2014, 2018]);
    expect(yearsIn('Ran the program 2014–2018, then 2014 again')).toEqual([2014, 2018]);
    expect(yearsIn('As of 2020-03-05 the team used Trello; 12000 users.')).toEqual([2020]);
  });

  it('takes a bare year followed by a noun as a count, and ignores years with no preposition', () => {
    expect(words('Northwind runs its software in 2000 branches.')).toEqual([]);
    expect(words('The 2018 budget was $40k.')).toEqual([]);
    expect(words('Avery prefers short agendas.')).toEqual([]);
    expect(words('Planned for spring 2018.')).toEqual([]);
  });
});
