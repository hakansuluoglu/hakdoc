// Extra notes the tour adds to its throwaway copy of the fixture vault: one note that carries every
// Markdown construct the app renders, and enough folders and files for the sidebars to look lived in.
// A name that ends in "/" is an empty folder. All text is written for this repository.

const everything = `---
summary: Notes on the shared roof garden, güncel durum ve yapılacaklar.
related: "[[Watering plan]]"
authors:
  - Çağla Öztürk
  - Iain Şahin
tags:
  - garden
  - field/measurements
aliases:
  - Roof garden log
plots: 14
published: true
started: 2026-03-21
reviewed: 2026-12-22T09:30:00
---
# Heading one: roof garden

Plain text with **strong**, *emphasis*, ***both***, ~~struck out~~, ==a highlight==, \`inline code\`, a footnote[^1] and another[^long]. Türkçe karakterler de burada: ğ ü ş ı ö ç İ.

%% A comment that the reading view never shows. %%

## Heading two with \`code\` and a [[Watering plan|link]]

Links: [[Watering plan]], [[Watering plan#Schedule|a heading]], [[Compost log]] (not created yet), [an external link](https://example.org/soil), https://example.org/a/rather/long/address/that/has/to/wrap/somewhere/without/breaking/the/layout. Tags: #garden #field/measurements #review.

### Heading three

هذه ملاحظة قصيرة مكتوبة من اليمين إلى اليسار لاختبار اتجاه النص، وفيها كلمة HakDoc والرقم 2026.

#### Heading four: İstanbul, Iğdır, Şırnak

##### Heading five

###### Heading six

---

## Lists

- Level one
\t- Level two with **bold** and [[Watering plan]]
\t\t- Level three
\t\t\t- Level four, the deepest item of this list
- A long item that reads like a definition. The balcony boxes were replanted on Tuesday, and the basil already looks happier than last year.

1. First step
2. Second step
\t1. Nested first
\t2. Nested second
\t\t- Bullet inside numbers
3. Third step

- [ ] To do
- [x] Done
- [/] In progress
- [-] Cancelled
- [>] Forwarded
- [!] Important
- [?] Question
\t- [ ] Nested open task

## Quotes and callouts

> Seedlings that were hardened off slowly coped with the wind far better than the ones moved out in a hurry.
>
> > A quote inside the quote.

> [!note] Note
> The balcony boxes were replanted on Tuesday.

> [!abstract] Summary
> Three weeks of readings, one table.

> [!info] Info
> Light is measured at nine and at noon.

> [!todo] To do
> Move the rain barrel.

> [!tip]+ Tip, foldable and open
> Water in the late afternoon: the sun is behind the roof by then.

> [!success] Success
> The fig tree recovered.

> [!question]- Question, folded
> Hidden until expanded.

> [!warning] Warning: frost hours
> Cover the seedlings when the night falls below three degrees.
> > [!example] Nested example
> > An inner callout with \`code\`.

> [!failure] Failure
> The first compost batch went sour.

> [!danger] Danger
> The ladder to the roof is loose.

> [!bug] Bug
> Aphids on the beans.

> [!quote] Quote
> Nobody expected the fig tree to recover.

## Code

\`\`\`ts
// Computes the watering time in minutes.
export class Schedule {
  private readonly minutes: number = 45;
  next(day: string): boolean {
    const pattern = /^(tue|thu)/i;
    return pattern.test(day) && this.minutes > 0;
  }
}
const label = 'Wednesday afternoon';
\`\`\`

\`\`\`css
.garden-card:hover {
  color: rgb(42 111 78) !important;
  padding: 12px var(--size-4-2);
}
\`\`\`

\`\`\`
a block without a language
  keeps its indentation
\`\`\`

## Tables

| Bed | Plant | Count |
| --- | --- | ---: |
| North | Tomato | 12 |
| South | Pepper, a longer cell | 8 |

| Week | Mon | Tue | Wed | Thu | Fri | Sat | Sun | Average | Note |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | 17170 | 17040 | 16910 | 16780 | 16650 | 16520 | 16390 | 16780 | clear skies all week |
| 2 | 16470 | 16340 | 16210 | 16080 | 15950 | 15820 | 15690 | 16080 | haze from Wednesday |

## Math and diagrams

Inline $e^{i\\pi} + 1 = 0$ and a block:

$$
\\int_0^1 x^2 \\, dx = \\frac{1}{3}
$$

\`\`\`mermaid
graph LR
  A[Seed] --> B[Seedling] --> C[Harvest]
\`\`\`

## Embeds

![[Watering plan#Schedule]]

An image in a sentence ![[Attachments/roof at dusk.png|96]] and one alone:

![[Attachments/roof at dusk.png]]

![[missing-photo.png]]

![[Not written yet]]

[^1]: The first footnote, short.
[^long]: The second footnote is longer. Seedlings that were hardened off slowly coped with the wind far better than the ones moved out in a hurry.
`;

const wateringPlan = `---
tags: [garden]
---
# Watering plan

A short plan that other notes link to and embed.

## Schedule

- Tuesday and Thursday: 45 minutes, late afternoon
- Saturday: 20 minutes

See [[Roof garden log]] for the readings.
`;

// A small community plugin of our own, so the tour meets what plugins add: the question asked before
// the first plugin may run, a ribbon icon, a status bar item and a settings tab built with `Setting`.
const pluginManifest = JSON.stringify({ id: 'tour-sample', name: 'Garden almanac', version: '1.2.0', minAppVersion: '1.0.0', description: 'Shows the next sowing date in the status bar. A plugin written for the tour.', author: 'HakDoc tour' }, null, 2);

const pluginMain = `const o = require('obsidian');
class AlmanacTab extends o.PluginSettingTab {
  display() {
    const el = this.containerEl;
    el.empty();
    new o.Setting(el).setName('Almanac').setHeading();
    new o.Setting(el).setName('Region').setDesc('Used to pick the sowing calendar.').addDropdown((d) => d.addOption('aegean', 'Aegean coast').addOption('anatolia', 'Central Anatolia').setValue('aegean'));
    new o.Setting(el).setName('Show in the status bar').setDesc('The next sowing date, next to the word count.').addToggle((t) => t.setValue(true));
    new o.Setting(el).setName('Note for sowing dates').setDesc('Dates are appended to this note.').addText((t) => t.setPlaceholder('Garden/Seedling calendar').setValue('Garden/Seedling calendar'));
    new o.Setting(el).setName('Days of notice').addSlider((s) => s.setLimits(1, 14, 1).setValue(5).setDynamicTooltip());
    new o.Setting(el).setName('Reminders').setHeading();
    new o.Setting(el).setName('Reminder text').setDesc('One reminder per line.').addTextArea((t) => t.setValue('Sow basil\\nTurn the compost'));
    new o.Setting(el).setName('Reset the almanac').setDesc('Forgets every recorded date.').addButton((b) => b.setButtonText('Reset').setWarning());
  }
}
module.exports = class Almanac extends o.Plugin {
  async onload() {
    this.addRibbonIcon('sprout', 'Garden almanac', () => new o.Notice('Next sowing: basil, in 5 days.'));
    this.addRibbonIcon('calendar-days', 'Sowing calendar', () => {});
    const item = this.addStatusBarItem();
    item.setText('Basil in 5 days');
    this.addStatusBarItem().setText('412 words');
    this.addCommand({ id: 'next', name: 'Show the next sowing date', callback: () => new o.Notice('Next sowing: basil, in 5 days.') });
    this.addSettingTab(new AlmanacTab(this.app, this));
  }
};
`;

// The garden's plants, people and plans: a small web of links, nested tags and properties of every
// type, so the graph, the link panes, the tag pane and the property panes have something to show.
const plant = (tag, props, body) => `---\ntags: [plant/${tag}]\n${props}---\n${body}`;

const balcony = `---
status: planning
budget: 450
started: 2026-11-02
tags: [project, garden]
---
# Balcony redesign

Basil and mint move to the rail, and the seedling calendar decides when. The [[Fig tree]] stays where it is; the [[Suppliers]] deliver the planters in spring.

## Goals

### More shade in the afternoon

A sail over the south corner, so the [[Watering plan]] can stay as it is.

### Room for a bench

Somewhere to sit between the boxes. See [[Bench measurements]].

## Layout

### North wall

Climbing beans on wires, the rain barrel underneath.

#### Wires and hooks

Three rows, forty centimetres apart.

### South rail

Herb boxes along the whole rail.

## Budget

### Planters

Four long planters, one of them for strawberries.

### Irrigation

A drip line from the barrel, with a timer.

## Open questions

- [ ] Ask the neighbours about the sail
- [ ] Measure the rail again
`;

const files = {
  '.obsidian/plugins/tour-sample/manifest.json': pluginManifest,
  '.obsidian/plugins/tour-sample/main.js': pluginMain,
  '.obsidian/community-plugins.json': JSON.stringify(['tour-sample']),
  // Random note is off in a fresh vault; on here, so its ribbon button is part of the tour.
  '.obsidian/core-plugins.json': JSON.stringify({ 'random-note': true }),
  '.obsidian/templates.json': JSON.stringify({ folder: 'Templates' }),
  '.obsidian/daily-notes.json': JSON.stringify({ folder: 'Daily', template: 'Templates/Daily' }),
  '.obsidian/graph.json': JSON.stringify({
    colorGroups: [
      { query: 'path:Garden/Plants', color: { a: 1, rgb: 0x4f9d69 } },
      { query: 'path:People', color: { a: 1, rgb: 0xd9a03f } },
    ],
  }),
  '.obsidian/bookmarks.json': JSON.stringify({
    items: [
      { type: 'file', ctime: 1766000000000, path: 'Garden/Roof garden log.md' },
      {
        type: 'group',
        ctime: 1766000000001,
        title: 'Balcony project',
        items: [
          { type: 'file', ctime: 1766000000002, path: 'Garden/Balcony redesign.md' },
          { type: 'file', ctime: 1766000000003, path: 'Garden/Watering plan.md', subpath: '#Schedule' },
          { type: 'folder', ctime: 1766000000004, path: 'Garden/Plants' },
        ],
      },
      { type: 'search', ctime: 1766000000005, query: 'tag:#plant/herb' },
      { type: 'url', ctime: 1766000000006, url: 'https://example.org/soil', title: 'Soil guide' },
    ],
  }),
  'Garden/Roof garden log.md': everything,
  'Garden/Watering plan.md': wateringPlan,
  'Garden/Seedling calendar.md': '# Seedling calendar\n\n- [ ] Sow basil\n- [x] Sow tomatoes\n',
  'Garden/2026 spring/Light readings.md': '# Light readings\n\n| Hour | Lux |\n| --- | ---: |\n| 09:00 | 18400 |\n| 12:00 | 62000 |\n',
  'Garden/2026 spring/Soil moisture.md': '# Soil moisture\n\nMeasured every morning with the same probe. #field/measurements\n',
  'Garden/A deliberately long file name that has to be cut off somewhere in the sidebar, revision 14 (final, really final).md': 'Long names must not break the layout.\n',
  'Reading list.md': '# Reading list\n\n- [[Roof garden log]]\n- [[Watering plan]]\n',
  'Inbox/Kısa uyarılar.md': 'Sulama saatini öğleden sonra dörde çektik.\n',
  'Garden/Balcony redesign.md': balcony,
  'Garden/Plants/Basil.md': plant('herb', 'bed: South rail\nsown: 2026-04-02\nplants: 6\nharvested: false\n', '# Basil\n\nSown next to the [[Tomato|tomatoes]]. Little and often, as the watering plan says for herbs.\n\nSee [[Watering plan#Schedule]] and [[Seedling calendar]].\n'),
  'Garden/Plants/Mint.md': plant('herb', 'bed: South rail\nsown: 2026-04-10\nplants: 2\nharvested: true\n', '# Mint\n\nKept in its own pot, away from the [[Basil]]: it spreads.\n'),
  'Garden/Plants/Tomato.md': plant('vegetable', 'bed: North\nsown: 2026-03-14\nplants: 12\nharvested: true\n', '# Tomato\n\nTwelve plants along the north wall, next to the [[Pepper|peppers]]. In July they need the whole watering plan, twice a day.\n\nReadings are in the [[Roof garden log]]. #review\n'),
  'Garden/Plants/Pepper.md': plant('vegetable', 'bed: North\nsown: 2026-03-20\nplants: 8\nharvested: false\n', '# Pepper\n\nSeeds from the [[Suppliers|seed shop]]; grown like the [[Tomato]].\n'),
  'Garden/Plants/Fig tree.md': plant('tree', 'bed: Corner\nplanted: 2019-05-01\nharvested: true\n', '# Fig tree\n\nRecovered after the hard winter; see the [[Roof garden log]] and the [[Pruning guide]].\n'),
  'Garden/Suppliers.md': '---\ntags: [garden]\n---\n# Suppliers\n\n- Seed shop on the corner: [[Pepper]], [[Basil]]\n- Planters: ordered by [[Iain Şahin]]\n',
  'Garden/Seed swap/': null,
  'People/Çağla Öztürk.md': '---\nrole: Keeps the log\ntags: [person]\n---\n# Çağla Öztürk\n\nWrites the [[Roof garden log]] and plans the [[Balcony redesign]].\n',
  'People/Iain Şahin.md': '---\nrole: Builds things\ntags: [person]\n---\n# Iain Şahin\n\nBuilt the planters; talks to the [[Suppliers]].\n',
  'Templates/Plant profile.md': '---\ntags: [plant]\nbed: \nsown: {{date}}\n---\n# {{title}}\n\n## Where\n\n## Care\n',
  'Templates/Meeting notes.md': '# {{title}}\n\n{{date}} at {{time}}\n\n## Agenda\n\n- \n\n## Decisions\n',
};

export default files;
