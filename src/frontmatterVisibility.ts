import { App, editorInfoField, MarkdownView, Notice } from 'obsidian';
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType } from '@codemirror/view';
import { StateEffect } from '@codemirror/state';

const refreshVisibility = StateEffect.define<null>();
const instances = new Set<{ refresh(): void }>();

class HiddenFrontmatterWidget extends WidgetType {
  constructor(private path: string, private reveal: (path: string) => void) { super(); }
  eq(other: HiddenFrontmatterWidget) { return other.path === this.path; }
  toDOM() {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ss-frontmatter-hidden';
    button.textContent = 'YAML скрыт · показать';
    button.setAttribute('aria-label', 'Показать YAML Frontmatter для этой заметки');
    button.onclick = event => { event.preventDefault(); event.stopPropagation(); this.reveal(this.path); };
    return button;
  }
  ignoreEvent() { return false; }
}

/** Visual-only frontmatter hiding. No transaction modifies note content. */
export class FrontmatterVisibility {
  private revealed = new Set<string>();
  constructor(private app: App, private showYaml: () => boolean) {}

  private frontmatterRange(view: EditorView, path: string): { from: number; to: number } | null {
    const fileInfo = view.state.field(editorInfoField, false);
    const file = fileInfo?.file;
    if (!file || file.path !== path) return null;
    const cached = this.app.metadataCache.getFileCache(file)?.frontmatter;
    const text = view.state.doc.toString();
    const match = text.match(/^---\r?\n[\s\S]*?^---(?=\r?$)/m);
    if (!match) return null;
    const marked = cached?.shikishelf === true || /^shikishelf:\s*true\s*(?:#.*)?$/m.test(match[0]) || (cached?.source === 'shikimori' && cached?.externalId != null) || (/^source:\s*['"]?shikimori['"]?\s*$/m.test(match[0]) && /^externalId:\s*\S+/m.test(match[0]));
    if (!marked) return null;
    return { from: 0, to: match[0].length };
  }

  private shouldHide(view: EditorView, path: string, range: { from: number; to: number }): boolean {
    if (this.showYaml() || this.revealed.has(path)) return false;
    // Reveal while the caret/selection is inside YAML so cursor movement and editing remain normal.
    return !view.state.selection.ranges.some(r => r.from <= range.to && r.to >= range.from);
  }

  extension() {
    const visibility = this;
    return ViewPlugin.fromClass(class {
      decorations: DecorationSet = Decoration.none;
      private path = '';
      constructor(private view: EditorView) { instances.add(this); this.rebuild(); }
      update(update: ViewUpdate) {
        if (update.docChanged || update.selectionSet || update.viewportChanged || update.transactions.some(t => t.effects.some(e => e.is(refreshVisibility)))) this.rebuild();
      }
      refresh() { this.rebuild(); }
      destroy() { instances.delete(this); }
      private rebuild() {
        this.decorations = Decoration.none;
        const info = this.view.state.field(editorInfoField, false);
        const path = info?.file?.path ?? '';
        this.path = path;
        if (!path) return;
        const text = this.view.state.doc.toString();
        const frontmatter = text.match(/^---\r?\n[\s\S]*?^---(?=\r?$)/m)?.[0] ?? '';
        const isShelf = /^shikishelf:\s*true\s*(?:#.*)?$/m.test(frontmatter) ||
          (/^source:\s*['"]?(?:shikimori|google_books)['"]?\s*$/m.test(frontmatter) && /^externalId:\s*\S+/m.test(frontmatter));
        const sourceRoot=this.view.dom.closest<HTMLElement>('.markdown-source-view');
        sourceRoot?.classList.toggle('ss-shikishelf-note', isShelf);
        sourceRoot?.classList.toggle('ss-yaml-visible', visibility.showYaml() || visibility.revealed.has(path));
        const range = visibility.frontmatterRange(this.view, path);
        if (!range || !visibility.shouldHide(this.view, path, range)) return;
        const widget = new HiddenFrontmatterWidget(path, p => visibility.reveal(p));
        this.decorations = Decoration.set([Decoration.replace({ widget, block: true }).range(range.from, range.to)]);
      }
    }, { decorations: plugin => plugin.decorations });
  }

  private reveal(path: string) { this.revealed.add(path); this.refresh(); }
  isRevealed(path: string) { return this.showYaml() || this.revealed.has(path); }

  /** Apply note-level styles to the actual Obsidian view, not the postprocessor's detached block node. */
  markNote(path: string) {
    const hidden = !this.isRevealed(path);
    this.app.workspace.iterateAllLeaves(leaf => {
      const view = leaf.view;
      if (!(view instanceof MarkdownView) || view.file?.path !== path) return;
      const roots = new Set<HTMLElement>([view.containerEl, ...Array.from(view.containerEl.querySelectorAll<HTMLElement>('.markdown-reading-view, .markdown-preview-view, .markdown-source-view'))]);
      for (const root of roots) {
        root.classList.add('ss-shikishelf-note');
        root.classList.toggle('ss-yaml-visible', !hidden);
      }
      view.containerEl.querySelectorAll<HTMLElement>('.metadata-container').forEach(properties => properties.classList.toggle('ss-shikishelf-properties-hidden', hidden));
    });
  }

  toggleCurrent() {
    const file = this.app.workspace.getActiveFile();
    if (!file) { new Notice('Сначала откройте заметку.'); return; }
    const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
    if (!(frontmatter?.shikishelf === true || (frontmatter?.source === 'shikimori' && frontmatter?.externalId != null))) {
      new Notice('Активная заметка не является карточкой OneMediaLib.'); return;
    }
    if (this.revealed.has(file.path)) this.revealed.delete(file.path); else this.revealed.add(file.path);
    this.refresh();
    new Notice(this.revealed.has(file.path) ? 'YAML показан для текущей заметки.' : 'YAML скрыт для текущей заметки.');
  }

  refresh() {
    for (const instance of instances) instance.refresh();
    this.app.workspace.iterateAllLeaves(leaf => {
      const view = leaf.view;
      if (!(view instanceof MarkdownView)) return;
      const file = view.file;
      const isShelf = Boolean(file && (() => {
        const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
        return fm?.shikishelf === true || (fm?.source === 'shikimori' && fm?.externalId != null);
      })());
      const roots=new Set(Array.from(view.containerEl.querySelectorAll<HTMLElement>('.markdown-reading-view, .markdown-preview-view, .markdown-source-view')));
      for (const root of roots) {
        // The source editor determines this class from its live YAML text, which can be newer than metadataCache.
        if (!root.classList.contains('markdown-source-view')) root.classList.toggle('ss-shikishelf-note', isShelf);
        root.classList.toggle('ss-yaml-visible', Boolean(file && this.isRevealed(file.path)));
      }
      if (file) view.containerEl.querySelectorAll<HTMLElement>('.metadata-container').forEach(properties => properties.classList.toggle('ss-shikishelf-properties-hidden', isShelf && !this.isRevealed(file.path)));
    });
  }
}
