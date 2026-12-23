import { describe, expect, it } from 'vitest';
import { moment } from '@obsidian';
import { fillTemplate, templatePath } from './variables';

describe('template variables (vault-format §6.4)', () => {
  const now = moment('2026-12-23T00:21:00');

  it('reproduces the live vector of the spec', () => {
    const out = fillTemplate('Template: {{title}} {{date}} {{time}} {{date:YYYY}} {{time:HH}}', { title: '2026/03/2026-03-05', now });
    expect(out).toBe('Template: 2026/03/2026-03-05 2026-12-23 00:21 2026 00');
  });

  it('matches without regard to case and leaves unknown variables alone', () => {
    expect(fillTemplate('{{TITLE}} {{Date}} {{TIME:HH:mm}} {{author}} <% tp.date.now() %>', { title: 'T', now })).toBe(
      'T 2026-12-23 00:21 {{author}} <% tp.date.now() %>',
    );
  });

  it('lets date and time swap once a format is given', () => {
    expect(fillTemplate('{{date:HH}}|{{time:YYYY}}', { title: '', now })).toBe('00|2026');
  });

  it('uses the configured formats for the bare forms only', () => {
    expect(fillTemplate('{{date}} {{time}} {{date:DD}}', { title: '', now, dateFormat: 'DD.MM.YYYY', timeFormat: 'H[h]' })).toBe('23.12.2026 0h 23');
  });

  it('does not treat `$` sequences in the title as replacement patterns', () => {
    expect(fillTemplate('[{{title}}]', { title: "a$&b$'c", now })).toBe("[a$&b$'c]");
  });

  it('a title that itself contains a variable is filled, as upstream replaces the title first', () => {
    expect(fillTemplate('{{title}}', { title: '{{date}}', now })).toBe('2026-12-23');
  });

  it('resolves the template setting to a path', () => {
    expect(templatePath('Templates/Daily')).toBe('Templates/Daily.md');
    expect(templatePath(' Templates/Daily.md ')).toBe('Templates/Daily.md');
    expect(templatePath('/Templates/v1.2/Daily')).toBe('Templates/v1.2/Daily.md');
    expect(templatePath('Templates/Board.canvas')).toBe('Templates/Board.canvas');
    expect(templatePath('')).toBe('');
    expect(templatePath(undefined)).toBe('');
  });
});
