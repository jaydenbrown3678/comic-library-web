// ==========================================================
// ProgressStore — mirrors the iOS app's ReadingProgressStore
// protocol/SwiftDataReadingProgressStore, but backed by
// localStorage instead of SwiftData. Same shape of methods,
// same responsibilities: favorites, reading progress,
// completion history.
// ==========================================================

const STORAGE_KEY = "comicLibrary.progress";
const APPEARANCE_KEY = "comicLibrary.appearanceMode";
const WALLPAPER_KEY = "comicLibrary.wallpaper";

const ProgressStore = {
  _readAll() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  },

  _writeAll(data) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    if (typeof scheduleCloudPush === "function") scheduleCloudPush();
  },

  _entry(comicID) {
    const all = this._readAll();
    return all[comicID] || null;
  },

  _upsert(comicID, patch) {
    const all = this._readAll();
    const existing = all[comicID] || {
      lastPageIndex: 0,
      isFavorite: false,
      lastOpenedAt: null,
      isCompleted: false,
      completedAt: null,
    };
    all[comicID] = { ...existing, ...patch };
    this._writeAll(all);
    return all[comicID];
  },

  lastPageIndex(comicID) {
    const e = this._entry(comicID);
    return e ? e.lastPageIndex : null;
  },

  updateLastPage(comicID, pageIndex) {
    this._upsert(comicID, { lastPageIndex: pageIndex, lastOpenedAt: Date.now() });
  },

  isFavorite(comicID) {
    const e = this._entry(comicID);
    return e ? !!e.isFavorite : false;
  },

  toggleFavorite(comicID) {
    const e = this._entry(comicID);
    const current = e ? !!e.isFavorite : false;
    this._upsert(comicID, { isFavorite: !current });
  },

  favoriteComicIDs() {
    const all = this._readAll();
    return Object.keys(all).filter((id) => all[id].isFavorite);
  },

  // lastPageIndex > 0 excludes comics not yet opened past page one.
  // isCompleted === false excludes anything finished. Sorted
  // newest-opened-first, same as the iOS store's sort descriptor.
  continueReadingEntries() {
    const all = this._readAll();
    return Object.entries(all)
      .filter(([, e]) => e.lastPageIndex > 0 && !e.isCompleted)
      .sort((a, b) => (b[1].lastOpenedAt || 0) - (a[1].lastOpenedAt || 0))
      .map(([comicID, e]) => ({ comicID, lastPageIndex: e.lastPageIndex }));
  },

  removeFromContinueReading(comicID) {
    this._upsert(comicID, { lastPageIndex: 0 });
  },

  markCompleted(comicID) {
    this._upsert(comicID, { isCompleted: true, completedAt: Date.now() });
  },

  // Un-marks a comic as completed, removing it from History. Doesn't
  // touch lastPageIndex — since that's still sitting at the final
  // page, the comic won't reappear in Continue Reading either
  // (matching continueReadingItems' own "at the last page = finished"
  // cutoff); it just stops showing anywhere; reading it again from
  // the reader will naturally re-mark it completed once it reaches
  // the last page again.
  removeFromHistory(comicID) {
    this._upsert(comicID, { isCompleted: false, completedAt: null });
  },

  completedComicIDs() {
    const all = this._readAll();
    return Object.entries(all)
      .filter(([, e]) => e.isCompleted)
      .sort((a, b) => (b[1].completedAt || 0) - (a[1].completedAt || 0))
      .map(([comicID]) => comicID);
  },
};

const AppearanceStore = {
  get() {
    return localStorage.getItem(APPEARANCE_KEY) || "system";
  },
  set(mode) {
    localStorage.setItem(APPEARANCE_KEY, mode);
  },
};

// "none" means the plain solid background (no wallpaper) — the
// default. Otherwise stores which of the available wallpaper slots
// (e.g. "wallpaper:1") is currently selected.
const WallpaperStore = {
  get() {
    return localStorage.getItem(WALLPAPER_KEY) || "none";
  },
  set(id) {
    localStorage.setItem(WALLPAPER_KEY, id);
  },
};