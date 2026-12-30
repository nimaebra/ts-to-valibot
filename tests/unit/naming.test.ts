import { describe, expect, it } from 'vitest';
import {
  defaultGetSchemaName,
  formatPropertyKey,
  isValidIdentifier,
  quoteString,
  serializeValue,
} from '../../src/core/naming';

describe('defaultGetSchemaName', () => {
  it.each([
    ['User', 'userSchema'],
    ['HTTPRequest', 'httpRequestSchema'],
    ['ID', 'idSchema'],
    ['user_profile', 'userProfileSchema'],
    ['_Private_', 'privateSchema'],
    ['X1Y', 'x1YSchema'],
    ['___', 'schema'],
    ['Größe', 'größeSchema'],
  ])('converts %s to %s', (name, expected) => {
    expect(defaultGetSchemaName(name)).toBe(expected);
  });
});

describe('identifiers and keys', () => {
  it('recognises valid identifiers', () => {
    expect(['a', '$', '_a1', 'é'].every(isValidIdentifier)).toBe(true);
    expect(['', '1a', 'a-b', 'a b'].some(isValidIdentifier)).toBe(false);
  });

  it.each([
    ['name', 'name'],
    ['a-b', "'a-b'"],
    ['__proto__', "['__proto__']"],
    ["it's", String.raw`'it\'s'`],
  ])('formats the key %s', (key, expected) => {
    expect(formatPropertyKey(key)).toBe(expected);
  });
});

describe('literals', () => {
  it.each(['a\\b', "'", '\n\r\t', '\u0000\u2028\u2029', '${x}`', '😀'])(
    'round-trips the string %j',
    (value) => {
      // eslint-disable-next-line @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call
      expect(new Function(`return ${quoteString(value)}`)()).toBe(value);
    },
  );

  it.each([
    [undefined],
    [null],
    [true],
    [-0],
    [1.5],
    [-10n],
    ['a'],
    [new Date(0)],
    [[1, ['a']]],
    [{ a: { 'b-c': null } }],
    [[]],
    [{}],
  ])('round-trips %s', (value) => {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call
    expect(new Function(`return ${serializeValue(value)}`)()).toEqual(value);
  });
});
