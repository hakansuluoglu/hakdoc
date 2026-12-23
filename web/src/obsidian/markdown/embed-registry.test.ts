import type * as O from 'obsidian';
import { describe, expect, it } from 'vitest';
import type * as I from '../internal';
import { registerBuiltins } from './builtins';
import { EmbedRegistry } from './embed-registry';
import { AUDIO_EXTENSIONS, IMAGE_EXTENSIONS, PDF_EXTENSIONS, VIDEO_EXTENSIONS } from './embeds';
import { builtinPostProcessors } from './post-processors';
import { MarkdownPreviewRenderer } from './renderer';

const creator: I.EmbedCreator = () => ({}) as I.EmbedComponent;
const file = (extension: string): O.TFile => ({ extension }) as O.TFile;

describe('EmbedRegistry', () => {
  it('starts empty, with a plain object plugins can read', () => {
    const registry = new EmbedRegistry();
    expect(registry.embedByExtension).toEqual({});
    expect(Object.hasOwn(registry, 'embedByExtension')).toBe(true);
    expect(registry.getEmbedCreator(file('md'))).toBeNull();
  });

  it('registers, looks up by file and unregisters', () => {
    const registry = new EmbedRegistry();
    registry.registerExtension('md', creator);
    registry.registerExtensions(['png', 'jpg'], creator);
    expect(registry.embedByExtension.md).toBe(creator);
    expect(registry.isExtensionRegistered('jpg')).toBe(true);
    expect(registry.getEmbedCreator(file('png'))).toBe(creator);
    expect(registry.getEmbedCreator(file('PNG'))).toBe(creator);
    expect(registry.getEmbedCreator(file('toString'))).toBeNull();
    registry.unregisterExtension('md');
    registry.unregisterExtensions(['png', 'jpg']);
    expect(registry.embedByExtension).toEqual({});
  });

  it('throws on a duplicate extension', () => {
    const registry = new EmbedRegistry();
    registry.registerExtension('md', creator);
    expect(() => registry.registerExtension('md', creator)).toThrow('Attempting to register an existing file extension "md"');
    expect(() => registry.registerExtensions(['pdf', 'md'], creator)).toThrow();
  });

  it('has the observed arities', () => {
    const prototype = EmbedRegistry.prototype;
    expect([
      prototype.registerExtension.length,
      prototype.registerExtensions.length,
      prototype.unregisterExtension.length,
      prototype.unregisterExtensions.length,
      prototype.isExtensionRegistered.length,
      prototype.getEmbedCreator.length,
    ]).toEqual([2, 2, 1, 1, 1, 1]);
  });
});

describe('registerBuiltins', () => {
  it('registers the media creators and leaves md to the editor', () => {
    const embedRegistry = new EmbedRegistry();
    registerBuiltins({ embedRegistry } as unknown as I.AppInternal);
    expect(Object.keys(embedRegistry.embedByExtension).sort()).toEqual(
      [...IMAGE_EXTENSIONS, ...AUDIO_EXTENSIONS, ...VIDEO_EXTENSIONS, ...PDF_EXTENSIONS].sort(),
    );
    expect(embedRegistry.isExtensionRegistered('md')).toBe(false);
    // The editor's registrar runs next and must be able to take `md` without a duplicate error.
    expect(() => embedRegistry.registerExtension('md', creator)).not.toThrow();
  });

  it('leaves the post-processor registry with the twelve built-ins, once', () => {
    const embedRegistry = new EmbedRegistry();
    registerBuiltins({ embedRegistry } as unknown as I.AppInternal);
    registerBuiltins({ embedRegistry } as unknown as I.AppInternal);
    const builtins = builtinPostProcessors();
    expect(builtins).toHaveLength(12);
    expect(MarkdownPreviewRenderer.postProcessors.filter((processor) => builtins.includes(processor))).toEqual(builtins);
  });
});
