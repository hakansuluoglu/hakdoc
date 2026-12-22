---
tags: [reference]
cssclasses: [wide]
rating: 4
done: false
---
# Markdown Tour

## Emphasis

Plain, *italic*, **bold**, ***both***, ~~struck~~, ==highlighted==, `inline code`, and a footnote[^1].

%% This comment must never render. %%

## Links

Internal [[Welcome]], aliased [[Welcome|the start page]], external [HakDoc](https://example.com), bare https://example.org.

## Lists and tasks

1. First
2. Second
   - Nested bullet
   - Another

- [ ] Open task #todo
- [x] Finished task
- [/] Half-done task
- [-] Cancelled task

## Callouts

> [!note] A note callout
> Body with a [[Welcome]] link.

> [!warning]- Folded by default
> Hidden until expanded.

> [!tip]+ Expanded by default
> > [!info] Nested
> > Inner body.

## Quote

> The quoted block has an id.

^quote-block

## Code

```ts
export function add(a: number, b: number): number {
  return a + b;
}
```

```mermaid
graph LR
  A[Note] --> B[Link] --> C[Graph]
```

## Math

Inline $e^{i\pi} + 1 = 0$ and a block:

$$
\int_0^1 x^2 \, dx = \frac{1}{3}
$$

## Table

| Feature | Status |
| --- | :---: |
| Wikilinks | yes |
| Embeds | yes |

## Embeds

![[Reference/Glossary#Vault]]

---

[^1]: The footnote text.
