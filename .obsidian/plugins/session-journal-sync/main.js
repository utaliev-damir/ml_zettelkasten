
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

  normalizeDate(raw) {
    const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(raw.trim());
    if (!match) return null;

    const [, year, month, day] = match;
    const iso = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;

    const parsed = new Date(`${iso}T00:00:00Z`);

    if (!Number.isFinite(parsed.getTime()) ||
        parsed.toISOString().slice(0, 10) !== iso) {
      return null;
    }

    return iso;
  }

  getSessions(markdown) {
    const lines = markdown.split(/\r?\n/);
    const tables = [];

    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].trim().startsWith('|')) continue;

      const start = i;

      while (
        i + 1 < lines.length &&
        lines[i + 1].trim().startsWith('|')
      ) i++;

      const end = i;

      const rows = lines.slice(start, end + 1).map(line =>
        line.trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map(v => v.trim())
      );

      if (rows.length < 2 ||
          !rows[1].every(v => /^:?-{3,}:?$/.test(v))) {
        continue;
      }

      const headings = rows[0].map(v => v.toLowerCase());

      const dateAt = headings.indexOf('дата');

      let numberAt = headings.indexOf('сессия');

      if (numberAt < 0) numberAt = headings.indexOf('№');

      if (dateAt < 0 || numberAt < 0) continue;

      let next = end + 1;

      while (next < lines.length && !lines[next].trim()) next++;

      tables.push({
        rows,
        dateAt,
        numberAt,
        anchored: /^\s*\^sessions\s*$/.test(lines[next] || '')
      });
    }

    const anchored = tables.filter(table => table.anchored);
    const candidates = anchored.length ? anchored : tables;

    this.tableIssue = null;

    if (candidates.length !== 1) {
      this.tableIssue = candidates.length > 1
        ? 'Найдено несколько таблиц сессий. Добавьте ^sessions под нужной таблицей.'
        : 'Не найдена таблица с колонками «Дата» и «Сессия» или «№».';

      return [];
    }

    const { rows, dateAt, numberAt } = candidates[0];

    const seen = new Set();
    const result = [];

    for (const row of rows.slice(2)) {
      const rawDate = row[dateAt] || '';
      const rawNumber = row[numberAt] || '';

      const date = this.normalizeDate(rawDate);

      const number =
        /^\d+$/.test(rawNumber) && Number(rawNumber) > 0
          ? String(Number(rawNumber))
          : null;

      if (!date || !number) continue;

      const key = `${date}#${number}`;

      if (seen.has(key)) continue;

      seen.add(key);
      result.push({ date, number, key });
    }

    return result.sort((a, b) =>
      b.date.localeCompare(a.date) ||
      Number(b.number) - Number(a.number)
    );
  }

  getExisting(markdown) {
    const found = new Set();

    const marker = /<!--\s*session-journal:([0-9]{4}-[0-9]{1,2}-[0-9]{1,2})#([0-9]+)\s*-->/g;

    for (const match of markdown.matchAll(marker)) {
      const date = this.normalizeDate(match[1]);

      if (date) {
        found.add(`${date}#${Number(match[2])}`);
      }
    }

    const heading = /^#{1,6}\s+(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\.\d{1,2}\.\d{4})\s*[—–-]\s*Сессия\s+(\d+)\s*$/gmi;

    for (const match of markdown.matchAll(heading)) {
      const raw = match[1];

      const date = this.normalizeDate(
        raw.includes('.')
          ? raw.split('.').reverse().join('-')
          : raw
      );

      if (date) {
        found.add(`${date}#${Number(match[2])}`);
      }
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

    if (file) {
      throw new Error(`Путь занят не файлом: ${path}`);
    }

    const folder = path.slice(0, path.lastIndexOf('/'));

    if (folder && !this.app.vault.getAbstractFileByPath(folder)) {
      await this.app.vault.createFolder(folder);
    }

    return await this.app.vault.create(
      path,
      '# Журнал открытий\n\n'
    );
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
          if (manual) {
            new Notice(`Не найден файл: ${SOURCE}`);
          }
          break;
        }

        const sessions = this.getSessions(
          await this.app.vault.read(file)
        );

        if (!sessions.length) {
          if (manual) {
            new Notice(
              this.tableIssue ||
              'В таблице нет корректных дат и номеров сессий.'
            );
          }
          break;
        }

        const journal = await this.ensureJournalFile();
        let added = 0;

        await this.app.vault.process(journal, content => {
          const existing = this.getExisting(content);

          const missing = sessions.filter(
            s => !existing.has(s.key)
          );

          added = missing.length;

          if (!added) return content;

          const sections = missing.map(
            s => this.section(s)
          ).join('\n');

          const h1 = content.match(
            /^(# [^\n]+\r?\n)(\r?\n)*/
          );

          if (h1) {
            return h1[1] + '\n' + sections +
              content.slice(h1[0].length);
          }

          return sections + content;
        });

        if (manual) {
          new Notice(
            added
              ? `Добавлено разделов: ${added}`
              : 'Журнал уже синхронизирован'
          );
        }

      } while (this.again);

    } catch (error) {
      console.error('[Session Journal Sync]', error);

      new Notice(
        'Ошибка синхронизации журнала. См. консоль Obsidian.'
      );

    } finally {
      this.syncing = false;
    }
  }
}

module.exports = SessionJournalSync;
