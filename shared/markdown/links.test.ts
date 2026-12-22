import { describe, expect, it } from 'vitest';
import {
  defaultCalloutTitle,
  encodeLinkUrl,
  getLinkpath,
  internalLinkFromUrl,
  isInternalUrl,
  linkDisplayText,
  parseEmbedDisplay,
  parseLinktext,
  parseWikilinkInner,
  stripHeading,
  stripHeadingForLink,
} from './links.ts';

describe('getLinkpath / parseLinktext', () => {
  it('splits at the first # and keeps it in the subpath', () => {
    expect(parseLinktext('foo')).toStrictEqual({ path: 'foo', subpath: '' });
    expect(parseLinktext('foo#bar')).toStrictEqual({ path: 'foo', subpath: '#bar' });
    expect(parseLinktext('Alpha#^blk1')).toStrictEqual({ path: 'Alpha', subpath: '#^blk1' });
    expect(parseLinktext('A#B#C')).toStrictEqual({ path: 'A', subpath: '#B#C' });
    expect(parseLinktext('#Local')).toStrictEqual({ path: '', subpath: '#Local' });
  });

  it('does not trim and does not handle the alias pipe', () => {
    expect(parseLinktext(' Alpha |alias')).toStrictEqual({ path: ' Alpha |alias', subpath: '' });
  });

  it('getLinkpath returns the file part', () => {
    expect(getLinkpath('Alpha#Heading Two')).toBe('Alpha');
    expect(getLinkpath('#x')).toBe('');
    expect(getLinkpath('foo#bar')).toBe('foo');
  });
});

describe('stripHeading / stripHeadingForLink', () => {
  it('match the documented examples', () => {
    expect(stripHeading('foo!"#$%&()*+,.:;<=>?@^`{|}~/[]\\\r\nbar')).toBe('foo bar');
    expect(stripHeadingForLink('foo:#|^\\\r\n%%[[]]bar')).toBe('foo bar');
    expect(stripHeading('A: b? [c] #d ^e | f')).toBe('A b c d e f');
    expect(stripHeadingForLink('A: b? [c] #d ^e | f')).toBe('A b? [c] d e f');
  });

  it('keep case, emphasis markers and collapse whitespace', () => {
    expect(stripHeading('  Second   *styled* Heading ')).toBe('Second styled Heading');
    expect(stripHeadingForLink('  Second   *styled* Heading ')).toBe('Second *styled* Heading');
    expect(stripHeadingForLink('a/b? c%d')).toBe('a/b? c%d');
  });
});

describe('wikilink text', () => {
  it('builds the default display text', () => {
    expect(linkDisplayText('Target Note#Second Section')).toBe('Target Note > Second Section');
    expect(linkDisplayText('#Local Heading')).toBe('Local Heading');
    expect(linkDisplayText('#^here')).toBe('^here');
    expect(linkDisplayText('A#')).toBe('A');
    expect(linkDisplayText('folder/Deep Note')).toBe('folder/Deep Note');
  });

  it('splits the alias at the first pipe that is not the first character', () => {
    expect(parseWikilinkInner('Target Note|a|b')).toStrictEqual({ link: 'Target Note', alias: 'a|b', displayText: 'a|b' });
    expect(parseWikilinkInner('|alias')).toStrictEqual({ link: '|alias', alias: null, displayText: '|alias' });
    expect(parseWikilinkInner('Target Note\\|alias')).toStrictEqual({ link: 'Target Note', alias: 'alias', displayText: 'alias' });
    expect(parseWikilinkInner(' Target Note ')).toStrictEqual({ link: 'Target Note', alias: null, displayText: 'Target Note' });
  });
});

describe('parseEmbedDisplay', () => {
  it('reads W and WxH with optional spaces from the part after the last pipe', () => {
    expect(parseEmbedDisplay('300', 'p.png')).toStrictEqual({ alt: 'p.png', width: 300 });
    expect(parseEmbedDisplay('300x200', 'p.png')).toStrictEqual({ alt: 'p.png', width: 300, height: 200 });
    expect(parseEmbedDisplay('cap|100x50', 'p.png')).toStrictEqual({ alt: 'cap', width: 100, height: 50 });
    expect(parseEmbedDisplay('alt|64', 'alt|64')).toStrictEqual({ alt: 'alt', width: 64 });
    expect(parseEmbedDisplay(' 100 x 50 ', 'p.png')).toStrictEqual({ alt: 'p.png', width: 100, height: 50 });
    expect(parseEmbedDisplay('0x40', 'p.png')).toStrictEqual({ alt: 'p.png', width: 0, height: 40 });
  });

  it('keeps everything else as alt text', () => {
    expect(parseEmbedDisplay(null, 'p.png')).toStrictEqual({ alt: 'p.png' });
    expect(parseEmbedDisplay('100|cap', 'p.png')).toStrictEqual({ alt: '100|cap' });
    for (const text of ['x200', '100x', '1e2', '80px', 'A caption']) {
      expect(parseEmbedDisplay(text, 'p.png')).toStrictEqual({ alt: text });
    }
  });
});

describe('Markdown link URLs', () => {
  it('is internal when relative or without a colon', () => {
    expect(isInternalUrl('Target%20Note.md')).toBe(true);
    expect(isInternalUrl('../outside.md')).toBe(true);
    expect(isInternalUrl('./with:colon.md')).toBe(true);
    expect(isInternalUrl('#heading')).toBe(true);
    for (const url of ['https://example.com', 'mailto:a@b.c', 'obsidian://open?vault=x', 'file:///tmp/x.txt']) {
      expect(isInternalUrl(url)).toBe(false);
    }
  });

  it('decodes and normalises internal URLs', () => {
    expect(internalLinkFromUrl('Target%20Note.md#Second%20Section')).toBe('Target Note.md#Second Section');
    expect(internalLinkFromUrl('Notes/Deep/Space%20Name.md')).toBe('Notes/Deep/Space Name.md');
    expect(internalLinkFromUrl('https://example.com')).toBeNull();
    expect(internalLinkFromUrl('bad%escape.md')).toBeNull();
  });

  it('encodes only space, backslash and control characters', () => {
    expect(encodeLinkUrl('Space Name.md#Heading Two')).toBe('Space%20Name.md#Heading%20Two');
    expect(encodeLinkUrl('a\\b\u0008c\u001Fd')).toBe('a%5Cb%08c%1Fd');
    expect(encodeLinkUrl('a#b^c(d)é\t\n')).toBe('a#b^c(d)é\t\n');
  });
});

describe('defaultCalloutTitle', () => {
  it('upper-cases the first letter and turns hyphens into spaces', () => {
    expect(defaultCalloutTitle('note')).toBe('Note');
    expect(defaultCalloutTitle('my-type')).toBe('My type');
    expect(defaultCalloutTitle('unknown-x')).toBe('Unknown x');
    expect(defaultCalloutTitle('tldr')).toBe('Tldr');
  });
});
