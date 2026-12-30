import { Injectable, signal } from '@angular/core';

export interface SelectionRibbonColorDotsItem {
  kind: 'color-dots';
  id: string;
  label?: string;
  colors: string[];
  activeColor: string | null;
  allowTransparent?: boolean;
  allowCustom?: boolean;
  onSelect: (colorHex: string | null) => void;
}

export interface SelectionRibbonSegmentedOption {
  label: string;
  title?: string;
  active: boolean;
  danger?: boolean;
  onClick: () => void;
}

export interface SelectionRibbonSegmentedItem {
  kind: 'segmented';
  id: string;
  label?: string;
  options: SelectionRibbonSegmentedOption[];
}

export interface SelectionRibbonSelectItem {
  kind: 'select';
  id: string;
  label?: string;
  value: string;
  placeholder?: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
}

export interface SelectionRibbonButtonItem {
  kind: 'button';
  id: string;
  label: string;
  title?: string;
  active?: boolean;
  primary?: boolean;
  danger?: boolean;
  onClick: () => void;
}

export interface SelectionRibbonDividerItem {
  kind: 'divider';
  id: string;
}

export interface SelectionRibbonHintItem {
  kind: 'hint';
  id: string;
  text: string;
}

export type SelectionRibbonItem =
  | SelectionRibbonColorDotsItem
  | SelectionRibbonSegmentedItem
  | SelectionRibbonSelectItem
  | SelectionRibbonButtonItem
  | SelectionRibbonDividerItem
  | SelectionRibbonHintItem;

export interface SelectionToolbarState {
  sourceId: string;
  badge: string;
  badgeColor?: string | null;
  hideClear?: boolean;
  items: SelectionRibbonItem[];
  onClear?: () => void;
}

@Injectable({ providedIn: 'root' })
export class SelectionToolbarService {
  readonly active = signal<SelectionToolbarState | null>(null);

  setSelection(state: SelectionToolbarState): void {
    this.active.set(state);
  }

  clearSource(sourceId: string): void {
    if (this.active()?.sourceId === sourceId) {
      this.active.set(null);
    }
  }

  clearAll(): void {
    const cur = this.active();
    this.active.set(null);
    cur?.onClear?.();
  }
}
