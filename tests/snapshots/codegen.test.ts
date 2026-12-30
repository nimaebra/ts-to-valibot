import { describe, expect, it } from 'vitest';
import { generate } from '../../src/core/generate';

const REAL_WORLD_SOURCE = `
/**
 * Application user record
 * @title User
 * @strict
 */
export interface User {
  /** @format uuid */
  id: string;
  /**
   * Primary email address
   * @format email Invalid email address
   * @example "jane@example.com"
   */
  email: string;
  /**
   * @minimum 18 Must be an adult
   * @integer
   */
  age: number;
  /** @default "member" */
  role?: 'admin' | 'member' | 'guest';
  /** @uniqueItems Duplicate tag */
  tags?: string[];
  /** @deprecated */
  legacyCode?: string;
}

export type Notification =
  | { type: 'email'; to: string; subject: string }
  | { type: 'sms'; phone: string }
  | { type: 'push'; deviceId: string; badge?: number };

export interface Category {
  id: string;
  parent: Category | null;
  children: Category[];
}
`;

describe('golden snapshots', () => {
  it('matches namespace importStyle snapshot', () => {
    const res = generate({
      sourceText: REAL_WORLD_SOURCE,
      importStyle: 'namespace',
      metadataMode: 'actions',
      keepComments: true,
      skipValidation: true,
    });
    expect(res.errors).toEqual([]);
    expect(res.getValibotSchemasFile('./models')).toMatchSnapshot();
  });

  it('matches named importStyle snapshot', () => {
    const res = generate({
      sourceText: REAL_WORLD_SOURCE,
      importStyle: 'named',
      metadataMode: 'metadata',
      skipValidation: true,
    });
    expect(res.errors).toEqual([]);
    expect(res.getValibotSchemasFile('./models')).toMatchSnapshot();
  });

  it('matches strictObject + no-variant snapshot', () => {
    const res = generate({
      sourceText: REAL_WORLD_SOURCE,
      objectMode: 'strictObject',
      useVariant: false,
      metadataMode: 'none',
      skipValidation: true,
    });
    expect(res.errors).toEqual([]);
    expect(res.getValibotSchemasFile('./models')).toMatchSnapshot();
  });
});
