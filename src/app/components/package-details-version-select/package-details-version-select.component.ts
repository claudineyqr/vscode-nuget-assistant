import { NgClass, NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  EventEmitter,
  HostListener,
  Input,
  OnChanges,
  Output,
  SimpleChanges,
  viewChild,
} from '@angular/core';
import { FaIconComponent } from '@fortawesome/angular-fontawesome';
import { CatalogEntry } from '../../models/package-meta';

@Component({
  selector: 'app-package-details-version-select',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './package-details-version-select.component.html',
  styleUrl: './package-details-version-select.component.css',
  imports: [NgClass, NgTemplateOutlet, FaIconComponent],
})
export class PackageDetailsVersionSelectComponent implements OnChanges {
  @Input() public inputId = 'package-version';
  @Input() public versions: CatalogEntry[] = [];
  @Input() public value: CatalogEntry | undefined;
  @Output() public readonly valueChange = new EventEmitter<CatalogEntry>();

  private readonly dropdownMenu = viewChild<ElementRef<HTMLElement>>('dropdownMenu');

  public isOpen = false;
  public activeIndex = -1;

  public get listboxId(): string {
    return `${this.inputId}-listbox`;
  }

  constructor(private readonly hostRef: ElementRef<HTMLElement>) {}

  public ngOnChanges(changes: SimpleChanges): void {
    if (changes['versions']) {
      this.isOpen = false;
      this.activeIndex = this.findSelectedIndex();
    } else if (changes['value'] && !this.isOpen) {
      this.activeIndex = this.findSelectedIndex();
    }
  }

  public getOptionId(index: number): string {
    return `${this.inputId}-option-${index}`;
  }

  public isSelected(version: CatalogEntry): boolean {
    return this.value === version || this.value?.version === version.version;
  }

  public getOptionClasses(version: CatalogEntry, index: number): string {
    if (index === this.activeIndex) {
      return 'bg-vscode-selection text-vscode-selection-foreground';
    }
    if (this.isSelected(version)) {
      return 'font-semibold text-vscode-input-foreground hover:bg-vscode-hover hover:text-vscode-hover-foreground';
    }
    return 'text-vscode-input-foreground hover:bg-vscode-hover hover:text-vscode-hover-foreground';
  }

  public toggle(): void {
    if (this.isOpen) {
      this.close();
      return;
    }
    this.open();
  }

  public open(): void {
    if (!this.versions.length) {
      return;
    }
    this.isOpen = true;
    this.activeIndex = Math.max(this.findSelectedIndex(), 0);
    queueMicrotask(() => this.scrollMenuIntoView());
  }

  public close(): void {
    this.isOpen = false;
  }

  public select(version: CatalogEntry): void {
    this.value = version;
    this.activeIndex = this.findSelectedIndex();
    this.isOpen = false;
    this.valueChange.emit(version);
  }

  public onTriggerKeydown(event: KeyboardEvent): void {
    if (!this.versions.length) {
      return;
    }
    if (event.key === 'Escape' && this.isOpen) {
      event.preventDefault();
      this.close();
      return;
    }
    if (event.key === 'Tab') {
      this.close();
      return;
    }
    if (this.handleNavigationKey(event)) {
      return;
    }
    if ((event.key === 'Enter' || event.key === ' ') && this.isOpen && this.activeIndex >= 0) {
      event.preventDefault();
      this.select(this.versions[this.activeIndex]);
    }
  }

  @HostListener('document:click', ['$event'])
  public onDocumentClick(event: MouseEvent): void {
    if (!this.isOpen) {
      return;
    }
    const target = event.target;
    if (target instanceof Node && !this.hostRef.nativeElement.contains(target)) {
      this.close();
    }
  }

  private handleNavigationKey(event: KeyboardEvent): boolean {
    const nextIndex = this.computeNextIndex(event.key);
    if (nextIndex === null) {
      return false;
    }
    event.preventDefault();
    if (!this.isOpen) {
      this.open();
    }
    this.activeIndex = nextIndex;
    queueMicrotask(() => this.scrollActiveOptionIntoView());
    return true;
  }

  private computeNextIndex(key: string): number | null {
    const lastIndex = this.versions.length - 1;
    const currentIndex = this.activeIndex >= 0 ? this.activeIndex : Math.max(this.findSelectedIndex(), 0);
    if (key === 'ArrowDown') {
      return this.isOpen ? Math.min(currentIndex + 1, lastIndex) : currentIndex;
    }
    if (key === 'ArrowUp') {
      return this.isOpen ? Math.max(currentIndex - 1, 0) : currentIndex;
    }
    if (key === 'Home') {
      return 0;
    }
    if (key === 'End') {
      return lastIndex;
    }
    return null;
  }

  private findSelectedIndex(): number {
    return this.versions.findIndex((version) => this.isSelected(version));
  }

  private scrollMenuIntoView(): void {
    const menu = this.dropdownMenu()?.nativeElement;
    if (!menu) {
      return;
    }
    if (typeof menu.scrollIntoView === 'function') {
      menu.scrollIntoView({ block: 'nearest' });
    }
    this.scrollActiveOptionIntoView();
  }

  private scrollActiveOptionIntoView(): void {
    const menu = this.dropdownMenu()?.nativeElement;
    if (!menu || this.activeIndex < 0) {
      return;
    }
    const option = menu.querySelector<HTMLElement>(`#${this.getOptionId(this.activeIndex)}`);
    if (option && typeof option.scrollIntoView === 'function') {
      option.scrollIntoView({ block: 'nearest' });
    }
  }
}
