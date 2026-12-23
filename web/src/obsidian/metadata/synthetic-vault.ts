// Test support: a deterministic vault-like set of notes for scale tests (unit and browser).
// The mix follows what real notes look like: frontmatter with a few properties, headings,
// paragraphs with wikilinks, embeds and tags, task lists, an occasional table, code block,
// callout and footnote. About 1.3 kB per note on average, a few of them much longer.

export interface SyntheticNote {
  path: string;
  text: string;
}

const WORDS = [
  'garden', 'meeting', 'budget', 'draft', 'ferry', 'window', 'ledger', 'summer', 'archive', 'signal', 'harbour', 'reading',
  'kitchen', 'project', 'winter', 'journal', 'bridge', 'recipe', 'travel', 'invoice', 'lecture', 'planning', 'weekly', 'review',
];
const FOLDERS = ['', 'Notes/', 'Projects/Alpha/', 'Projects/Beta/', 'Journal/2026/', 'Areas/Health/', 'Archive/Old/'];
const TAGS = ['#project', '#idea', '#area/health', '#area/work', '#todo', '#reading/books', '#journal'];

export function syntheticVault(count: number, seedValue: number = 20261223): SyntheticNote[] {
  let seed = seedValue;
  const random = (n: number): number => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return seed % n;
  };
  const word = (): string => WORDS[random(WORDS.length)]!;
  const sentence = (words: number): string => {
    const parts: string[] = [];
    for (let i = 0; i < words; i++) parts.push(word());
    return parts.join(' ');
  };
  const paths: string[] = [];
  for (let i = 0; i < count; i++) paths.push(`${FOLDERS[i % FOLDERS.length]}Note ${i}.md`);
  const link = (): string => {
    // One link in ten points at a note that does not exist.
    if (random(10) === 0) return `[[Missing ${random(50)}]]`;
    const target = random(count);
    return random(4) === 0 ? `[[Note ${target}#Details|${word()}]]` : `[[Note ${target}]]`;
  };

  const notes: SyntheticNote[] = [];
  for (let i = 0; i < count; i++) {
    const lines: string[] = [];
    if (i % 3 !== 0) {
      lines.push('---', `title: ${sentence(3)}`, `created: 2026-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`);
      lines.push(`tags: [${word()}, ${word()}]`, `rating: ${random(5)}`, `done: ${random(2) === 0}`);
      if (i % 5 === 0) lines.push(`related: "[[Note ${random(count)}]]"`);
      lines.push('---', '');
    }
    lines.push(`# Note ${i}`, '');
    // Every fortieth note is long, like a meeting log or a book summary.
    const sections = i % 40 === 7 ? 30 : 2 + random(3);
    for (let s = 0; s < sections; s++) {
      lines.push(`## ${s === 0 ? 'Details' : sentence(2)}`, '');
      lines.push(`${sentence(12)} ${link()} ${sentence(8)} ${TAGS[random(TAGS.length)]} ${sentence(6)}. *${word()}* and **${word()}** with \`${word()}\`.`, '');
      switch (random(6)) {
        case 0:
          lines.push(`- [ ] ${sentence(4)} ${link()}`, `- [x] ${sentence(3)}`, `  - ${sentence(3)} ^block${i}x${s}`, '');
          break;
        case 1:
          lines.push(`> [!note] ${sentence(2)}`, `> ${sentence(9)} ${link()}`, '');
          break;
        case 2:
          lines.push('| a | b |', '| --- | --- |', `| ${word()} | ${link().replace('|', '\\|')} |`, '');
          break;
        case 3:
          lines.push('```js', `const ${word()} = ${random(100)};`, '```', '');
          break;
        case 4:
          lines.push(`${sentence(6)}[^n${s}] ![[Diagram ${random(20)}.png]]`, '', `[^n${s}]: ${sentence(5)}`, '');
          break;
        default:
          lines.push(`${sentence(20)}.`, '');
      }
    }
    notes.push({ path: paths[i]!, text: lines.join('\n') });
  }
  return notes;
}
