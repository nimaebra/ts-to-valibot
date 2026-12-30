import { describe, expect, it } from 'vitest';
import { ImportTracker } from '../../src/core/emitter/import-tracker';

describe('ImportTracker', () => {
  it('emits namespace import in namespace mode', () => {
    const tracker = new ImportTracker('namespace');
    expect(tracker.use('object')).toBe('v.object');
    expect(tracker.use('null')).toBe('v.null');
    expect(tracker.renderImport()).toBe("import * as v from 'valibot';");
  });

  it('emits sorted named imports and maps reserved keywords', () => {
    const tracker = new ImportTracker('named');
    expect(tracker.use('string')).toBe('string');
    expect(tracker.use('null')).toBe('null_');
    expect(tracker.use('enum')).toBe('enum_');
    expect(tracker.use('void')).toBe('void_');
    expect(tracker.useType('GenericSchema')).toBe('GenericSchema');
    expect(tracker.renderImport()).toBe(
      "import { enum_, type GenericSchema, null_, string, void_ } from 'valibot';",
    );
  });

  it('aliases imports that collide with local schema names', () => {
    const tracker = new ImportTracker('named', ['object', 'string']);
    expect(tracker.use('object')).toBe('vObject');
    expect(tracker.use('string')).toBe('vString');
    expect(tracker.renderImport()).toBe(
      "import { object as vObject, string as vString } from 'valibot';",
    );
  });
});
