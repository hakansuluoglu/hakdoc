import { parse, stringify } from 'yaml';

/**
 * Parses a YAML document into plain JSON-like values.
 *
 * The YAML 1.2 core schema is what frontmatter needs: dates and date-times
 * stay strings, `007` is the number 7, an empty value is `null`. Throws on
 * invalid YAML, like the reference implementation.
 */
export function parseYaml(yaml: string): any {
  return parse(yaml);
}

/**
 * Serialises a value as YAML in the style frontmatter is written by hand:
 * key order kept, block-style lists indented under their key, plain scalars
 * unquoted where that is valid, double quotes otherwise, no line folding.
 */
export function stringifyYaml(obj: any): string {
  return stringify(obj, {
    // Folding long scalars would reformat values the user never touched.
    lineWidth: 0,
    indent: 2,
    // `key:` rather than `key: null`, which is how an empty property is kept.
    nullStr: '',
    defaultStringType: 'PLAIN',
    defaultKeyType: 'PLAIN',
    aliasDuplicateObjects: false,
  });
}
