// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { notImplemented } from '../not-implemented';

export function prepareFuzzySearch(query: string): (text: string) => O.SearchResult | null {
  throw notImplemented('prepareFuzzySearch');
}

export function prepareSimpleSearch(query: string): (text: string) => O.SearchResult | null {
  throw notImplemented('prepareSimpleSearch');
}

export function sortSearchResults(results: O.SearchResultContainer[]): void {
  throw notImplemented('sortSearchResults');
}

export function renderMatches(el: HTMLElement | DocumentFragment, text: string, matches: O.SearchMatches | null, offset?: number): void {
  throw notImplemented('renderMatches');
}

export function renderResults(el: HTMLElement, text: string, result: O.SearchResult, offset?: number): void {
  throw notImplemented('renderResults');
}
