// Which widget a property gets when nobody assigned one: inferred from the values seen in the
// vault (design/compat/markdown.md §2.7, vault-format.md §1.8).

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Widget id for one value, or `null` when the value says nothing (an empty property).
 *
 * Observed: string → `text`, list → `multitext`, number → `number`, boolean → `checkbox`,
 * `YYYY-MM-DD` → `date`. A date-time string showed as `text`, so `datetime` is never inferred;
 * it has to be assigned. A nested object has no widget: `unknown`, as the reference's
 * `data-property-type` says.
 */
export function inferPropertyWidget(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return 'multitext';
  switch (typeof value) {
    case 'string':
      return DATE.test(value) ? 'date' : 'text';
    case 'number':
      return 'number';
    case 'boolean':
      return 'checkbox';
    default:
      return 'unknown';
  }
}

/** Combines what two notes say about the same property: agreement keeps the widget, anything else is text. */
export function mergeInferredWidgets(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null || a === b) return a;
  return 'text';
}
