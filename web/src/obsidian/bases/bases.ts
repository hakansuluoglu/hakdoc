// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { Component } from '../base/component';
import { notImplemented } from '../not-implemented';

export class BasesEntry implements O.BasesEntry {
  file!: O.TFile;
  getValue(propertyId: O.BasesPropertyId): O.Value | null {
    throw notImplemented('BasesEntry.getValue');
  }
}

export class BasesEntryGroup implements O.BasesEntryGroup {
  key?: O.Value;
  entries!: O.BasesEntry[];
  hasKey(): boolean {
    throw notImplemented('BasesEntryGroup.hasKey');
  }
}

export class BasesQueryResult implements O.BasesQueryResult {
  data!: O.BasesEntry[];
  get groupedData(): O.BasesEntryGroup[] {
    throw notImplemented('BasesQueryResult.groupedData');
  }
  get properties(): O.BasesPropertyId[] {
    throw notImplemented('BasesQueryResult.properties');
  }
  getSummaryValue(queryController: O.QueryController, entries: O.BasesEntry[], prop: O.BasesPropertyId, summaryKey: string): O.Value {
    throw notImplemented('BasesQueryResult.getSummaryValue');
  }
}

export abstract class BasesView extends Component implements O.BasesView {
  abstract type: string;
  app!: O.App;
  config!: O.BasesViewConfig;
  allProperties!: O.BasesPropertyId[];
  data!: O.BasesQueryResult;
  protected constructor(controller: O.QueryController) {
    super();
  }
  abstract onDataUpdated(): void;
  createFileForView(baseFileName?: string, frontmatterProcessor?: (frontmatter: any, file: O.TFile) => void): Promise<void> {
    throw notImplemented('BasesView.createFileForView');
  }
}

export class BasesViewConfig implements O.BasesViewConfig {
  name!: string;
  get(key: string): unknown {
    throw notImplemented('BasesViewConfig.get');
  }
  getAsPropertyId(key: string): O.BasesPropertyId | null {
    throw notImplemented('BasesViewConfig.getAsPropertyId');
  }
  getEvaluatedFormula(view: O.BasesView, key: string): O.Value {
    throw notImplemented('BasesViewConfig.getEvaluatedFormula');
  }
  set(key: string, value: any | null): void {
    throw notImplemented('BasesViewConfig.set');
  }
  getOrder(): O.BasesPropertyId[] {
    throw notImplemented('BasesViewConfig.getOrder');
  }
  getSort(): O.BasesSortConfig[] {
    throw notImplemented('BasesViewConfig.getSort');
  }
  getDisplayName(propertyId: O.BasesPropertyId): string {
    throw notImplemented('BasesViewConfig.getDisplayName');
  }
}

export class QueryController extends Component implements O.QueryController {}

export class RenderContext implements O.RenderContext {
  hoverPopover!: O.HoverPopover | null;
}
