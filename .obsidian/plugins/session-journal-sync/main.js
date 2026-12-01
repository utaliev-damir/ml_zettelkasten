const { Plugin, TFile, Notice, normalizePath } = require('obsidian');

const SOURCE = '_прогресс/Трекер сессий.md';
const JOURNAL = '_прогресс/Журнал открытий.md';

class SessionJournalSync extends Plugin {
  async onload() {
    this.timer = null;
    this.syncing = false;
    this.again = false;

    this.addCommand({
      id: 'sync-sessions',
      name: 'Синхронизировать журнал сессий',
      callback: () => this.sync(true)
    });

    this.registerEvent(this.app.vault.on('modify', file => {
      if (file instanceof TFile && file.path === SOURCE) this.schedule();
    }));
    this.registerEvent(this.app.vault.on('create', file => {
      if (file instanceof TFile && file.path === SOURCE) this.schedule();
    }));

    this.app.workspace.onLayoutReady(() => this.schedule());
  }

  onunload() {
    if (this.timer) clearTimeout(this.timer);
  }

  schedule() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.sync(false);
    }, 800);
  }

  getSessions(markdown) {
    const lines = markdown.split(/\r?\n/);
    let anchor = lines.findIndex(line => /^\s*\^sessions\s*$/.test(line));
    if (anchor < 0) return [];
    // Only inspect the table directly before ^sessions, not other tables in the note.
    let end = anchor - 1;
    while (end >= 0 && !lines[end].trim()) end--;
    if (end < 0 || !lines[end].trim().startsWith('|')) return [];
    let start = end;
    while (start > 0 && lines[start - 1].trim().startsWith('|')) start--;
    const rows = lines.slice(start, end + 1).map(line =>
      line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(v => v.trim())
    );
    if (rows.length < 3) return [];
    const headings = rows[0].map(v => v.toLowerCase());
    const dateAt = headings.indexOf('дата');
    let numberAt = headings.indexOf('сессия');
    if (numberAt < 0) numberAt = headings.indexOf('№');
    if (dateAt < 0 || numberAt < 0) return [];

    const seen = new Set();
    const result = [];
    for (const row of rows.slice(2)) {
      const rawDate = row[dateAt] || '';
      const rawNumber = row[numberAt] || '';
      const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : null;
      const number = /^\d+$/.test(rawNumber) && Number(rawNumber) > 0 ? String(Number(rawNumber)) : null;
      if (!date || !number) continue;
      const key = `${date}#${number}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ date, number, key });
    }
    return result.sort((a, b) => b.date.localeCompare(a.date) || Number(b.number) - Number(a.number));
  }

  getExisting(markdown) {
    const found = new Set();
    const marker = /<!--\s*session-journal:([0-9]{4}-[0-9]{2}-[0-9]{2})#([0-9]+)\s*-->/g;
    for (const match of markdown.matchAll(marker)) found.add(`${match[1]}#${Number(match[2])}`);
    // Also accept existing headings created manually, to avoid duplicates.
    const heading = /^#{1,6}\s+(\d{4}-\d{2}-\d{2}|\d{2}\.\d{2}\.\d{4})\s*[—–-]\s*Сессия\s+(\d+)\s*$/gmi;
    for (const match of markdown.matchAll(heading)) {
      const raw = match[1];
      const date = raw.includes('.') ? raw.split('.').reverse().join('-') : raw;
      found.add(`${date}#${Number(match[2])}`);
    }
    return found;
  }

  section(session) {
    const [year, month, day] = session.date.split('-');
    return `## ${day}.${month}.${year} — Сессия ${session.number}\n<!-- session-journal:${session.key} -->\n\n`;
  }

  async ensureJournalFile() {
    const path = normalizePath(JOURNAL);
    let file = this.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) return file;
    if (file) throw new Error(`Путь занят не файлом: ${path}`);
    const folder = path.slice(0, path.lastIndexOf('/'));
    if (folder && !this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder);
    // A title is optional; headings are prepended below it if present.
    return await this.app.vault.create(path, '# Журнал открытий\n\n');
  }

  async sync(manual) {
    if (this.syncing) {
      this.again = true;
      return;
    }
    this.syncing = true;
    try {
      do {
        this.again = false;
        const file = this.app.vault.getAbstractFileByPath(SOURCE);
        if (!(file instanceof TFile)) {
          if (manual) new Notice(`Не найден файл: ${SOURCE}`);
          break;
        }
        const sessions = this.getSessions(await this.app.vault.read(file));
        if (!sessions.length) {
          if (manual) new Notice('Не найдена таблица перед ^sessions с колонками «Дата» и «Сессия» или «№».');
          break;
        }
        const journal = await this.ensureJournalFile();
        let added = 0;
        await this.app.vault.process(journal, content => {
          const existing = this.getExisting(content);
          const missing = sessions.filter(s => !existing.has(s.key));
          added = missing.length;
          if (!added) return content;
          const sections = missing.map(s => this.section(s)).join('\n');
          // Keep the initial H1 at the top, if present; put newest session below it.
          const h1 = content.match(/^(# [^\n]+\r?\n)(\r?\n)*/);
          if (h1) return h1[1] + '\n' + sections + content.slice(h1[0].length);
          return sections + content;
        });
        if (manual) new Notice(added ? `Добавлено разделов: ${added}` : 'Журнал уже синхронизирован');
      } while (this.again);
    } catch (error) {
      console.error('[Session Journal Sync]', error);
      new Notice('Ошибка синхронизации журнала. См. консоль Obsidian.');
    } finally {
      this.syncing = false;
    }
  }
}

module.exports = SessionJournalSync;
