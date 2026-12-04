import { describe, expect, it } from 'vitest';
import { csvText } from '../export.js';

const body = (rows) => csvText(rows).slice(1);   /* without the BOM */

describe('csvText', () => {
  it('quotes commas, quotes and newlines', () => {
    expect(body([['a,b', 'say "hi"', 'x\ny']])).toBe('"a,b","say ""hi""","x\ny"');
  });
  it('neutralises formula starters with an apostrophe (= + - @ tab CR)', () => {
    expect(body([['=SUM(A1)', '+998 90 123 45 67', '-1+2', '@cmd', '\tx']])).toBe("'=SUM(A1),'+998 90 123 45 67,'-1+2,'@cmd,'\tx");
    expect(body([['\rx']])).toBe('"\'\rx"');
  });
  it('leaves normal text and real numbers alone (a negative number stays a number)', () => {
    expect(body([['Ali', 5000, -250, '', null]])).toBe('Ali,5000,-250,,');
  });
});
