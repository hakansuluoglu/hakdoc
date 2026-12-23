import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { getIcon } from '../icons/icons';
import { MetadataCache } from './metadata-cache';
import { MetadataTypeManager } from './metadata-type-manager';
import { InlineParseBackend } from './parse-backend';
import { createFakeApp, settled } from './testing';

const TYPES = '.obsidian/types.json';

function create(typesJson?: string) {
  const made = createFakeApp();
  if (typesJson !== undefined) made.vault.hidden.set(TYPES, typesJson);
  const cache = new MetadataCache(made.app);
  cache.parseBackend = new InlineParseBackend();
  made.fake.metadataCache = cache;
  const types = new MetadataTypeManager(made.app);
  made.fake.metadataTypeManager = types;
  return { ...made, cache, types };
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('MetadataTypeManager', () => {
  it('registers the observed widget ids with the observed shape', () => {
    const { types } = create();
    expect(Object.keys(types.registeredTypeWidgets).sort()).toEqual(
      ['aliases', 'checkbox', 'date', 'datetime', 'file', 'folder', 'multitext', 'number', 'property', 'tags', 'text'].sort(),
    );
    for (const [id, widget] of Object.entries(types.registeredTypeWidgets)) {
      expect(widget.type).toBe(id);
      expect(typeof widget.name()).toBe('string');
      expect(widget.name.length).toBe(0);
      expect(widget.validate.length).toBe(1);
      expect(widget.render.length).toBe(3);
      expect(getIcon(widget.icon), `icon of ${id}`).not.toBeNull();
    }
    expect(types.registeredTypeWidgets.aliases!.reservedKeys).toEqual(['aliases']);
    expect(types.registeredTypeWidgets.tags!.reservedKeys).toEqual(['tags']);
    expect(types.getWidget('number')).toBe(types.registeredTypeWidgets.number);
    expect(types.getWidget('nope')).toBeUndefined();
    expect(types.app).toBeDefined();
  });

  it('a fresh vault has the three built-in assignments and writes nothing on load', async () => {
    const { types, vault } = create();
    await types.load();
    expect(types.assignedWidgets).toEqual({ aliases: 'aliases', cssclasses: 'multitext', tags: 'tags' });
    expect(types.getAllProperties()).toEqual({
      aliases: { name: 'aliases', widget: 'aliases', type: 'aliases' },
      cssclasses: { name: 'cssclasses', widget: 'multitext', type: 'multitext' },
      tags: { name: 'tags', widget: 'tags', type: 'tags' },
    });
    expect(types.getAllProperties()).toBe(types.properties);
    await wait(600);
    expect(vault.hidden.has(TYPES)).toBe(false);
  });

  it('loads types.json, keeps unknown widget ids, and survives a broken file', async () => {
    const loaded = create(JSON.stringify({ types: { Due: 'date', score: 'number', odd: 'plugin-widget', bad: 7, tags: 'text' } }));
    await loaded.types.load();
    expect(loaded.types.assignedWidgets).toEqual({ aliases: 'aliases', cssclasses: 'multitext', tags: 'tags', Due: 'date', score: 'number', odd: 'plugin-widget' });
    expect(loaded.types.getAssignedWidget('due')).toBe('date');
    expect(loaded.types.getAssignedWidget('DUE')).toBe('date');
    expect(loaded.types.getAssignedWidget('nothing')).toBeNull();
    expect(loaded.types.getPropertyInfo('Due')).toEqual({ name: 'Due', widget: 'date', type: 'date' });

    const broken = create('{ not json');
    await broken.types.load();
    expect(broken.types.assignedWidgets).toEqual({ aliases: 'aliases', cssclasses: 'multitext', tags: 'tags' });
    const array = create('[1, 2]');
    await array.types.load();
    expect(array.types.getAssignedWidget('tags')).toBe('tags');
  });

  it('setType saves { "types": {…} } once for a burst, fires changed, and is a no-op when nothing changes', async () => {
    const { types, vault } = create();
    await types.load();
    const events: unknown[] = [];
    types.on('changed', (name) => events.push(name));
    const write = vi.spyOn(vault, 'writeConfigJson');

    // What Tasks does on every start: one call per property.
    for (const name of ['TQ_explain', 'TQ_short_mode', 'TQ_show_tree']) types.setType(name, 'checkbox');
    types.setType('TQ_extra_instructions', 'text');
    expect(events).toEqual(['TQ_explain', 'TQ_short_mode', 'TQ_show_tree', 'TQ_extra_instructions']);
    expect(types.getAllProperties().tq_explain).toEqual({ name: 'TQ_explain', widget: 'checkbox', type: 'checkbox' });
    // Tasks reads `[name]?.type` on the result, keyed by the name it used.
    expect(types.getPropertyInfo('TQ_explain')?.type).toBe('checkbox');
    await wait(650);
    expect(write).toHaveBeenCalledTimes(1);
    expect(vault.hidden.get(TYPES)).toBe(
      JSON.stringify({ types: { aliases: 'aliases', cssclasses: 'multitext', tags: 'tags', TQ_explain: 'checkbox', TQ_short_mode: 'checkbox', TQ_show_tree: 'checkbox', TQ_extra_instructions: 'text' } }, null, 2),
    );

    // The next start: the same calls change nothing and write nothing.
    events.length = 0;
    for (const name of ['TQ_explain', 'TQ_short_mode', 'TQ_show_tree']) types.setType(name, 'checkbox');
    await wait(650);
    expect(events).toEqual([]);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('unsetType removes the assignment; reserved keys cannot be changed or removed', async () => {
    const { types, vault } = create(JSON.stringify({ types: { due: 'date' } }));
    await types.load();
    const events: unknown[] = [];
    types.on('changed', (name) => events.push(name));
    types.unsetType('Due');
    types.unsetType('never-assigned');
    types.setType('tags', 'text');
    types.setType('Aliases', 'multitext');
    types.unsetType('cssclasses');
    expect(events).toEqual(['Due']);
    expect(types.assignedWidgets).toEqual({ aliases: 'aliases', cssclasses: 'multitext', tags: 'tags' });
    await types.save();
    expect(JSON.parse(vault.hidden.get(TYPES)!)).toEqual({ types: { aliases: 'aliases', cssclasses: 'multitext', tags: 'tags' } });
  });

  it('a later spelling of the same key replaces the earlier one', async () => {
    const { types } = create();
    await types.load();
    types.setType('Status', 'text');
    types.setType('status', 'multitext');
    expect(types.assignedWidgets).toMatchObject({ status: 'multitext' });
    expect(types.assignedWidgets.Status).toBeUndefined();
    expect(types.getAssignedWidget('STATUS')).toBe('multitext');
  });

  it('infers the widget of unassigned properties from the vault and follows the notes', async () => {
    const { types, cache, vault } = create(JSON.stringify({ types: { rating: 'text' } }));
    vault.add('A.md', '---\ncreated: 2026-01-02\ncount: 3\ndone: true\nrating: 5\ntags: [a]\nlist: [x]\n---\n');
    await types.load();
    await cache.initialize();
    // `finished` refreshes the list synchronously.
    expect(types.getAllProperties()).toMatchObject({
      created: { name: 'created', widget: 'date' },
      count: { name: 'count', widget: 'number' },
      done: { name: 'done', widget: 'checkbox' },
      // Assigned beats inferred.
      rating: { name: 'rating', widget: 'text' },
      tags: { name: 'tags', widget: 'tags' },
      list: { name: 'list', widget: 'multitext' },
    });
    expect(cache.getAllPropertyInfos().rating).toEqual({ name: 'rating', widget: 'text', occurrences: 1 });

    const events: unknown[] = [];
    types.on('changed', (name) => events.push(name ?? 'list'));
    vault.add('B.md', '---\nplace: here\n---\n');
    await settled(cache);
    await wait(300);
    expect(types.getPropertyInfo('place')).toEqual({ name: 'place', widget: 'text', type: 'text' });
    expect(events).toEqual(['list']);

    // An assignment made later shows in the cache's view at once.
    types.setType('count', 'text');
    expect(cache.getAllPropertyInfos().count).toEqual({ name: 'count', widget: 'text', occurrences: 1 });
    types.unsetType('count');
    expect(types.getPropertyInfo('count')?.widget).toBe('number');
  });

  it('getTypeInfo gives the expected and the inferred widget', async () => {
    const { types, cache, vault } = create(JSON.stringify({ types: { due: 'date' } }));
    vault.add('A.md', '---\ncount: 3\n---\n');
    await types.load();
    await cache.initialize();
    const w = types.registeredTypeWidgets;
    expect(types.getTypeInfo('due', 'not a date')).toEqual({ expected: w.date, inferred: w.text });
    expect(types.getTypeInfo('count', 'three')).toEqual({ expected: w.number, inferred: w.text });
    expect(types.getTypeInfo('new', true)).toEqual({ expected: w.checkbox, inferred: w.checkbox });
    expect(types.getTypeInfo('new', ['a'])).toEqual({ expected: w.multitext, inferred: w.multitext });
    expect(types.getTypeInfo('new', { nested: 1 })).toEqual({ expected: w.text, inferred: w.text });
    expect(types.getTypeInfo('new', null)).toEqual({ expected: w.text, inferred: w.text });
    expect(types.getTypeInfo('Tags', 'x')).toEqual({ expected: w.tags, inferred: w.text });
  });

  it('re-reads types.json when someone else changes it, and stays quiet about its own writes', async () => {
    const { types, vault } = create();
    await types.load();
    const events: unknown[] = [];
    types.on('changed', (name) => events.push(name ?? 'reloaded'));

    types.setType('mine', 'number');
    await wait(1200);
    expect(events).toEqual(['mine']);

    vault.hidden.set(TYPES, JSON.stringify({ types: { aliases: 'aliases', cssclasses: 'multitext', tags: 'tags', theirs: 'date' } }));
    vault.trigger('raw', TYPES);
    vault.trigger('raw', '.obsidian/app.json');
    await wait(650);
    expect(events).toEqual(['mine', 'reloaded']);
    expect(types.getAssignedWidget('theirs')).toBe('date');
    expect(types.getAssignedWidget('mine')).toBeNull();
    expect(types.getPropertyInfo('mine')).toBeUndefined();
  });

  it('keeps a change made while its own write is coming back, and one made while someone else writes', async () => {
    const { types, vault } = create();
    await types.load();
    types.setType('first', 'number');
    // Saved at 500 ms; the echo of that write schedules a re-read at about 1000 ms.
    await wait(700);
    expect(JSON.parse(vault.hidden.get(TYPES)!).types.first).toBe('number');
    types.setType('second', 'date');
    await wait(450);
    // The re-read ran in between and must not have dropped what is not saved yet.
    expect(types.getAssignedWidget('second')).toBe('date');
    await wait(400);
    expect(JSON.parse(vault.hidden.get(TYPES)!).types).toMatchObject({ first: 'number', second: 'date' });

    // Someone else writes while a local change is still waiting to be saved.
    types.setType('mine', 'checkbox');
    types.unsetType('first');
    vault.hidden.set(TYPES, JSON.stringify({ types: { aliases: 'aliases', cssclasses: 'multitext', tags: 'tags', first: 'number', second: 'date', theirs: 'text' } }, null, 2));
    types['requestSave'].cancel();
    await types['reload']();
    expect(types.assignedWidgets).toEqual({ aliases: 'aliases', cssclasses: 'multitext', tags: 'tags', second: 'date', theirs: 'text', mine: 'checkbox' });
    await types.save();
    expect(JSON.parse(vault.hidden.get(TYPES)!).types).toEqual({ aliases: 'aliases', cssclasses: 'multitext', tags: 'tags', second: 'date', theirs: 'text', mine: 'checkbox' });
  });

  it('validate tells a fitting value from a mismatch', () => {
    const { types } = create();
    const w = types.registeredTypeWidgets;
    const cases: Array<[string, unknown, boolean]> = [
      ['text', 'a', true], ['text', 3, true], ['text', null, true], ['text', ['a'], false], ['text', { a: 1 }, false],
      ['number', 3, true], ['number', '3', false], ['number', null, true], ['number', NaN, false],
      ['checkbox', false, true], ['checkbox', 'true', false], ['checkbox', undefined, true],
      ['date', '2026-01-02', true], ['date', '2026-01-02T10:00:00', false], ['date', 'soon', false], ['date', null, true],
      ['datetime', '2026-01-02T10:00:00', true], ['datetime', '2026-01-02 10:00', true], ['datetime', '2026-01-02', true], ['datetime', 'now', false],
      ['multitext', ['a', 2], true], ['multitext', 'single', true], ['multitext', [{ a: 1 }], false], ['multitext', 5, false],
      ['tags', ['a'], true], ['aliases', 'One', true], ['aliases', true, false],
    ];
    for (const [id, value, fits] of cases) expect(w[id]!.validate(value), `${id} ${JSON.stringify(value)}`).toBe(fits);
  });
});
