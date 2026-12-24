// ==========================================================
// Buddha's Comic Library — Web
// Mirrors the iOS app's architecture: a data layer (comics.json,
// same shape as the Swift manifest), a "ViewModel"-ish layer
// (grouping/search/continue-reading logic), and render functions
// standing in for SwiftUI Views.
// ==========================================================

let ALL_COMICS = [];

// ---------- What's New popup ----------
// Bump APP_VERSION and update CHANGELOG_ITEMS whenever a new set of
// changes is deployed — the popup below compares this against what
// the person last saw (stored in localStorage) and shows itself
// exactly once per version, automatically, with no other tracking
// needed. Just edit these two things each time; nothing else to
// wire up.
const APP_VERSION = "2026-12-24.1";
const CHANGELOG_ITEMS = [
  "New two-page reading mode — tap the book icon at the top of the reader to see pages side by side",
  "Manage Images has a new \"Restore from site\" button that brings your already-deployed images back so you can keep adding to them",
  "Added wallpaper backgrounds — pick one in Settings",
  "Fixed transparent PNGs turning black when uploaded",
  "Fixed wallpaper going stale after other uploads",
  "Finishing a comic now correctly moves it to History",
  "Added a way to remove items from History",
  "Pages can now be uploaded in batches (e.g. 30 at a time) instead of all at once",
];
let currentReaderComic = null;
let currentReaderPage = 0;

// ---------- Page range expansion (mirrors iOS PageRange) ----------

// Expands a condensed range description into the full ordered list
// of image paths, instead of requiring every page listed by hand.
// Example range: { folder: "images/pages/little-nemo-1905",
//                   prefix: "page-", start: 1, end: 3,
//                   extension: "jpg", padding: 1 }
// expands to:
//   images/pages/little-nemo-1905/page-1.jpg
//   images/pages/little-nemo-1905/page-2.jpg
//   images/pages/little-nemo-1905/page-3.jpg
function expandPageRange(range) {
  const { folder, prefix = "", start, end, extension = "jpg", padding = 1 } = range;
  if (start > end) return [];
  const paths = [];
  for (let n = start; n <= end; n++) {
    const padded = String(n).padStart(padding, "0");
    paths.push(`${folder}/${prefix}${padded}.${extension}`);
  }
  return paths;
}

// Resolves a comic's page images, in priority order:
// 1. Images actually uploaded via "Manage Images" (IndexedDB) — the
//    normal path for most users now.
// 2. An explicit `pageImages` array in comics.json (full manual
//    control via file paths — still supported for advanced users).
// 3. `pageImageRanges` in comics.json (condensed path-based ranges).
// 4. null — the reader falls back to plain "Page N" placeholders.
function staticPageList(comic) {
  if (Array.isArray(comic.pageImages) && comic.pageImages.length) return comic.pageImages;
  if (Array.isArray(comic.pageImageRanges)) return comic.pageImageRanges.flatMap(expandPageRange);
  return [];
}

// How many pages already exist as real files listed in comics.json
// (highest listed page, ignoring empty slots).
function staticPageCount(comic) {
  const list = staticPageList(comic);
  let highest = -1;
  list.forEach((p, i) => { if (p) highest = i; });
  return highest + 1;
}

// Merges pages stored in this browser with pages already listed in
// comics.json, page by page, so new uploads add to old ones instead
// of hiding them.
function resolvePageImages(comic) {
  const total = effectivePageCount(comic);
  const staticList = staticPageList(comic);
  const merged = [];
  let hasAny = false;
  for (let i = 0; i < total; i++) {
    const url = IMAGE_URLS.get(`${comic.id}:page:${i}`) || staticList[i] || null;
    if (url) hasAny = true;
    merged.push(url);
  }
  return hasAny ? merged : null;
}

const COLOR_NAME_MAP = {
  red: "highlight",
  yellow: "accent",
  blue: "secondary-highlight",
  green: "green",
  purple: "purple",
  orange: "orange",
  pink: "pink",
};

function resolveAccentVar(colorName) {
  const mapped = colorName ? COLOR_NAME_MAP[colorName.toLowerCase()] : null;
  return mapped ? `var(--${mapped})` : null;
}

// ---------- Data / grouping (mirrors LibraryViewModel) ----------

async function loadComics() {
  const res = await fetch("data/comics.json");
  ALL_COMICS = await res.json();
}

function comicsByCategory() {
  const byCategory = {};
  for (const comic of ALL_COMICS) {
    (byCategory[comic.category] ||= []).push(comic);
  }
  return Object.keys(byCategory)
    .sort((a, b) => a.localeCompare(b))
    .map((category) => {
      const comicsInCategory = byCategory[category];
      const direct = comicsInCategory.filter((c) => !c.subcategory);
      const bySub = {};
      comicsInCategory
        .filter((c) => c.subcategory)
        .forEach((c) => (bySub[c.subcategory] ||= []).push(c));
      const subcategories = Object.keys(bySub)
        .sort((a, b) => a.localeCompare(b))
        .map((name) => ({ name, comics: bySub[name] }));
      const colorOverride = comicsInCategory.find((c) => c.categoryColor)?.categoryColor || null;
      return { category, direct, subcategories, colorOverride };
    });
}

function favoriteComics() {
  const ids = new Set(ProgressStore.favoriteComicIDs());
  return ALL_COMICS.filter((c) => ids.has(c.id));
}

function continueReadingItems() {
  const byId = Object.fromEntries(ALL_COMICS.map((c) => [c.id, c]));
  return ProgressStore.continueReadingEntries()
    .map((e) => {
      const comic = byId[e.comicID];
      if (!comic) return null;
      const totalPages = effectivePageCount(comic);
      if (e.lastPageIndex >= totalPages - 1) return null; // finished
      return { comic, lastPageIndex: e.lastPageIndex, progress: (e.lastPageIndex + 1) / totalPages };
    })
    .filter(Boolean);
}

function historyComics() {
  const byId = Object.fromEntries(ALL_COMICS.map((c) => [c.id, c]));
  return ProgressStore.completedComicIDs().map((id) => byId[id]).filter(Boolean);
}

function searchResults(query) {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return ALL_COMICS.filter(
    (c) =>
      c.title.toLowerCase().includes(q) ||
      c.author.toLowerCase().includes(q) ||
      c.category.toLowerCase().includes(q) ||
      (c.subcategory && c.subcategory.toLowerCase().includes(q))
  );
}

// ---------- Cover rendering (mirrors ComicCoverCell) ----------

function coverArtHTML(comic) {
  const uploadedURL = coverImageURL(comic.id);
  const src = uploadedURL || comic.coverImage;
  if (src) {
    return `<img class="cover-img" src="${src}" alt="${escapeHTML(comic.title)}" data-fallback-title="${escapeHTML(comic.title)}" loading="lazy" onerror="handleCoverImgError(this)">`;
  }
  return `<div class="cover-art">${escapeHTML(comic.title)}</div>`;
}

// If a real cover image fails to load (missing file, bad path), fall
// back to the text-placeholder look instead of showing a broken-image
// icon. Reads the title from a data attribute so we never have to
// hand-build a JS string with the title embedded in it (which risks
// breaking on titles containing quotes).
function handleCoverImgError(imgEl) {
  const placeholder = document.createElement("div");
  placeholder.className = "cover-art";
  placeholder.textContent = imgEl.dataset.fallbackTitle || "";
  imgEl.replaceWith(placeholder);
}

function renderCoverCell(comic, { accentVar = null, progress = null } = {}) {
  const isFav = ProgressStore.isFavorite(comic.id);
  const style = accentVar ? ` style="--cover-accent:${accentVar}"` : "";
  return `
    <div class="cover-cell">
      <a href="#/comic/${comic.id}" class="cover-art-wrap pressable" data-comic-id="${comic.id}">
        ${coverArtHTML(comic)}
        <div class="cover-outline"${style}></div>
        ${isFav ? `<div class="cover-fav-badge">${ICONS.star}</div>` : ""}
        ${
          progress !== null
            ? `<div class="cover-progress-track"><div class="cover-progress-fill"${style} style="width:${Math.min(100, Math.max(0, progress * 100))}%"></div></div>`
            : ""
        }
      </a>
      <div class="cover-title">${escapeHTML(comic.title)}</div>
      <div class="cover-meta">${escapeHTML(comic.author)} · ${comic.year}</div>
    </div>`;
}

function renderSubcategoryTile(category, sub, accentVar) {
  const rep = sub.comics.find((c) => c.isSubcategoryCover) || sub.comics[0];
  const style = accentVar ? ` style="--cover-accent:${accentVar}"` : "";
  // Priority for the tile's art: a dedicated image uploaded just for
  // this subcategory (live, this browser) → an embedded dedicated
  // image baked in during a prior export (works for any visitor) →
  // falls back to reusing the representative comic's own cover.
  const dedicatedURL = subcategoryCoverImageURL(category, sub.name) || rep.subcategoryCoverImage;
  const artHTML = dedicatedURL
    ? `<img class="cover-img" src="${dedicatedURL}" alt="${escapeHTML(sub.name)}" data-fallback-title="${escapeHTML(sub.name)}" loading="lazy" onerror="handleCoverImgError(this)">`
    : coverArtHTML(rep);
  return `
    <div class="cover-cell">
      <a href="#/subcategory/${encodeURIComponent(category)}/${encodeURIComponent(sub.name)}" class="cover-art-wrap pressable">
        ${artHTML}
        <div class="cover-outline"${style}></div>
        <div class="count-badge"${style}>${sub.comics.length}</div>
      </a>
      <div class="cover-title">${escapeHTML(sub.name)}</div>
      <div class="cover-meta">${sub.comics.length} stories</div>
    </div>`;
}

function renderContinueReadingCell(item) {
  return `
    <div class="cover-cell">
      <a href="#/comic/${item.comic.id}" class="cover-art-wrap pressable">
        ${coverArtHTML(item.comic)}
        <div class="cover-outline"></div>
        <div class="cover-progress-track"><div class="cover-progress-fill" style="width:${item.progress * 100}%"></div></div>
      </a>
      <div class="cover-actions">
        <button class="pressable" data-action="complete" data-id="${item.comic.id}" style="color:var(--accent)" aria-label="Mark as completed">${ICONS.check}</button>
        <button class="pressable" data-action="remove" data-id="${item.comic.id}" style="color:var(--highlight)" aria-label="Remove from Continue Reading">${ICONS.xCircle}</button>
      </div>
    </div>`;
}

function renderHistoryCell(comic) {
  return `
    <div class="cover-cell">
      <a href="#/comic/${comic.id}" class="cover-art-wrap pressable" data-comic-id="${comic.id}">
        ${coverArtHTML(comic)}
        <div class="cover-outline"></div>
      </a>
      <div class="cover-title">${escapeHTML(comic.title)}</div>
      <div class="cover-actions">
        <button class="pressable" data-action="remove-history" data-id="${comic.id}" style="color:var(--highlight)" aria-label="Remove from History">${ICONS.xCircle}</button>
      </div>
    </div>`;
}

// ---------- Screens ----------

function renderLibrary() {
  const container = document.getElementById("main-content");
  document.getElementById("search-input").style.display = "";

  if (ALL_COMICS.length === 0) {
    container.innerHTML = emptyStateHTML(ICONS.emptyBook, "No Comics Yet", "Add comics to the manifest to see them here.");
    return;
  }

  const cr = continueReadingItems();
  const favs = favoriteComics();
  const categories = comicsByCategory();

  let html = `<div class="hairline"></div>`;

  if (cr.length) {
    html += `
      <div class="shelf stagger-in">
        <div class="shelf-header"><div class="shelf-title" style="color:var(--accent)">Continue Reading</div></div>
        <div class="shelf-scroll">${cr.map(renderContinueReadingCell).join("")}</div>
        <div class="hairline" style="margin-top:14px"></div>
      </div>`;
  }

  if (favs.length) {
    html += `
      <div class="shelf stagger-in">
        <div class="shelf-header"><div class="shelf-title" style="color:var(--highlight)">Favorites</div></div>
        <div class="shelf-scroll">${favs.map((c) => renderCoverCell(c, { accentVar: "var(--highlight)" })).join("")}</div>
        <div class="hairline" style="margin-top:14px"></div>
      </div>`;
  }

  categories.forEach((group, i) => {
    const accentVar = resolveAccentVar(group.colorOverride) || (i % 2 === 0 ? "var(--secondary-highlight)" : "var(--accent)");
    const tiles = [
      ...group.direct.map((c) => renderCoverCell(c, { accentVar })),
      ...group.subcategories.map((s) => renderSubcategoryTile(group.category, s, accentVar)),
    ].join("");
    html += `
      <div class="shelf stagger-in">
        <div class="shelf-header">
          <div class="shelf-title" style="color:${accentVar}">${escapeHTML(group.category)}</div>
          <a class="shelf-seeall" href="#/category/${encodeURIComponent(group.category)}">See All</a>
        </div>
        <div class="shelf-scroll">${tiles}</div>
        <div class="hairline" style="margin-top:14px"></div>
      </div>`;
  });

  container.innerHTML = html;
  attachContinueReadingHandlers();
}

function renderCategoryGrid(categoryName) {
  document.getElementById("search-input").style.display = "none";
  const group = comicsByCategory().find((g) => g.category === categoryName);
  const container = document.getElementById("main-content");
  if (!group) {
    container.innerHTML = emptyStateHTML(ICONS.emptyBook, "Not Found", "This category doesn't exist.");
    return;
  }
  const accentVar = resolveAccentVar(group.colorOverride) || "var(--accent)";
  const tiles = [
    ...group.direct.map((c) => renderCoverCell(c, { accentVar })),
    ...group.subcategories.map((s) => renderSubcategoryTile(group.category, s, accentVar)),
  ].join("");
  container.innerHTML = `
    ${backHeaderHTML(group.category.toUpperCase())}
    <div class="three-col-grid">${tiles}</div>`;
}

function renderSubcategoryGrid(categoryName, subName) {
  document.getElementById("search-input").style.display = "none";
  const group = comicsByCategory().find((g) => g.category === categoryName);
  const sub = group?.subcategories.find((s) => s.name === subName);
  const container = document.getElementById("main-content");
  if (!sub) {
    container.innerHTML = emptyStateHTML(ICONS.emptyBook, "Not Found", "This subcategory doesn't exist.");
    return;
  }
  container.innerHTML = `
    ${backHeaderHTML(subName.toUpperCase())}
    <div class="three-col-grid">${sub.comics.map((c) => renderCoverCell(c, { accentVar: "var(--accent)" })).join("")}</div>`;
}

function renderSearch(query) {
  const container = document.getElementById("main-content");
  const results = searchResults(query);
  if (!results.length) {
    container.innerHTML = emptyStateHTML(
      `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`,
      "No Results",
      `No comics match "${escapeHTML(query)}."`
    );
    return;
  }
  container.innerHTML = `<div class="grid-view">${results.map((c) => renderCoverCell(c, { accentVar: "var(--accent)" })).join("")}</div>`;
}

function backHeaderHTML(title) {
  return `
    <div style="display:flex;align-items:center;gap:8px;padding:4px 16px 12px;">
      <a href="#/" class="icon-button pressable" style="width:30px;height:30px;">${ICONS.chevronLeft}</a>
      <div style="font-weight:800;font-size:15px;letter-spacing:1px;">${title}</div>
    </div>`;
}

function emptyStateHTML(iconSVG, title, message) {
  return `<div class="empty-state">${iconSVG}<h3>${title}</h3><p>${message}</p></div>`;
}

function escapeHTML(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

// ---------- Continue Reading actions ----------

function attachContinueReadingHandlers() {
  document.querySelectorAll('[data-action="complete"]').forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      ProgressStore.markCompleted(btn.dataset.id);
      renderLibrary();
    });
  });
  document.querySelectorAll('[data-action="remove"]').forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      ProgressStore.removeFromContinueReading(btn.dataset.id);
      renderLibrary();
    });
  });
}

// ---------- Reader ----------

// Reader layout preference: one page at a time, or two side by side
// like an open book (page 1 alone as the cover, then 2-3, 4-5, ...).
const ReaderPrefs = {
  KEY: "comicLibrary.readerSpread",
  getSpread() {
    try { return localStorage.getItem(this.KEY) === "1"; } catch (e) { return false; }
  },
  setSpread(on) {
    try { localStorage.setItem(this.KEY, on ? "1" : "0"); } catch (e) {}
  },
};

function loadImageElement(src) {
  return new Promise((resolve) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => resolve(null);
    im.src = src;
  });
}

// Joins two page images into one wide image (left page, right page)
// and returns a blob URL. Using ONE image per spread means the
// existing pinch / double-tap zoom and swipe paging work unchanged.
// A missing page is drawn as a blank half so the other still shows.
async function composeSpreadURL(srcA, srcB) {
  const [a, b] = await Promise.all([srcA ? loadImageElement(srcA) : null, srcB ? loadImageElement(srcB) : null]);
  const MAX_H = 1600;
  const refH = Math.max((a && a.naturalHeight) || 0, (b && b.naturalHeight) || 0) || 1200;
  const H = Math.min(refH, MAX_H);
  const wOf = (im) => (im ? Math.round(im.naturalWidth * (H / im.naturalHeight)) : Math.round(H * 0.66));
  const wA = wOf(a);
  const wB = wOf(b);
  const canvas = document.createElement("canvas");
  canvas.width = wA + wB;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#111";
  ctx.fillRect(0, 0, canvas.width, H);
  if (a) ctx.drawImage(a, 0, 0, wA, H);
  if (b) ctx.drawImage(b, wA, 0, wB, H);
  const blob = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.85));
  canvas.width = canvas.height = 0;
  return blob ? URL.createObjectURL(blob) : null;
}

function openReader(comicId) {
  const comic = ALL_COMICS.find((c) => c.id === comicId);
  if (!comic) return;
  currentReaderComic = comic;
  const existingView = document.getElementById("reader-view");
  if (existingView._handleReaderKeydown) {
    document.removeEventListener("keydown", existingView._handleReaderKeydown);
    existingView._handleReaderKeydown = null;
  }
  // Uses whichever is higher: what comics.json originally declared,
  // or however many pages are actually uploaded — so a comic added
  // in batches (e.g. 30 pages at a time) is fully readable even
  // before its comics.json entry has been updated to match.
  const totalPages = effectivePageCount(comic);
  const saved = ProgressStore.lastPageIndex(comicId);
  currentReaderPage = saved != null ? Math.min(saved, totalPages - 1) : 0;
  // Covers reopening a comic that was already left on its last page
  // in a previous session — this path never goes through goToPage(),
  // so it needs the same completion check applied here too.
  // A "slide" is what's on screen at once: one page, or in two-page
  // mode a pair (the cover stays alone, then 2-3, 4-5, ...).
  const spread = ReaderPrefs.getSpread() && totalPages > 1;
  const slides = [];
  if (spread) {
    slides.push([0]);
    for (let p = 1; p < totalPages; p += 2) slides.push(p + 1 < totalPages ? [p, p + 1] : [p]);
  } else {
    for (let p = 0; p < totalPages; p++) slides.push([p]);
  }
  const slideCount = slides.length;
  const slideOfPage = (p) => (spread ? Math.ceil(p / 2) : p);
  let currentSlide = slideOfPage(currentReaderPage);
  const counterText = (s) => {
    const pg = slides[s];
    return pg.length === 2 ? `PAGES ${pg[0] + 1}–${pg[1] + 1} OF ${totalPages}` : `PAGE ${pg[0] + 1} OF ${totalPages}`;
  };

  if (currentSlide === slideCount - 1) {
    ProgressStore.markCompleted(comicId);
  }

  const resolvedPageImages = resolvePageImages(comic);
  const view = document.getElementById("reader-view");
  view.innerHTML = `
    <div class="reader-nav">
      <button class="icon-button pressable" id="reader-close">${ICONS.chevronLeft}</button>
      <div class="reader-nav-title">${escapeHTML(comic.title)}</div>
      <div class="reader-nav-actions">
        <button class="icon-button pressable ${spread ? "active" : ""}" id="reader-spread" title="Two-page view" aria-label="Two-page view">${ICONS.spread}</button>
        <button class="icon-button pressable" id="reader-zoom-out">${ICONS.zoomOut}</button>
        <button class="icon-button pressable" id="reader-zoom-in">${ICONS.zoomIn}</button>
        <button class="icon-button pressable" id="reader-info">${ICONS.info}</button>
        <button class="icon-button pressable" id="reader-fav">${ProgressStore.isFavorite(comicId) ? ICONS.star : ICONS.starOutline}</button>
      </div>
    </div>
    <div class="reader-page-stage" id="reader-stage">
      <div class="reader-track" id="reader-track">
        ${slides
          .map((slidePages) => {
            if (slidePages.length === 2) {
              const [a, b] = slidePages;
              const hasAny = resolvedPageImages && (resolvedPageImages[a] || resolvedPageImages[b]);
              const content = hasAny
                ? `<img class="reader-page-img" data-spread="${a},${b}" alt="Pages ${a + 1}–${b + 1}">`
                : `<div class="reader-page-content">Pages ${a + 1}–${b + 1}</div>`;
              return `<div class="reader-page">${content}</div>`;
            }
            const p = slidePages[0];
            const src = resolvedPageImages && resolvedPageImages[p];
            // data-src, not src — the actual image isn't loaded until
            // loadNearbyPageImages() assigns it, once this page is
            // close enough to the one being viewed. Loading every
            // page's full image up front (the old behavior) is what
            // was crashing on phones and slowing page turns down for
            // longer comics.
            const content = src
              ? `<img class="reader-page-img" data-src="${src}" alt="Page ${p + 1}" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'reader-page-content',textContent:'Page ${p + 1} (image not found)'}))">`
              : `<div class="reader-page-content">Page ${p + 1}</div>`;
            return `<div class="reader-page">${content}</div>`;
          })
          .join("")}
      </div>
    </div>
    <div class="reader-counter" id="reader-counter">${counterText(currentSlide)}</div>
    <button class="reader-arrow reader-arrow-left" id="reader-arrow-left" aria-label="Previous page">${ICONS.chevronLeft}</button>
    <button class="reader-arrow reader-arrow-right" id="reader-arrow-right" aria-label="Next page">${ICONS.chevronRight}</button>
  `;
  view.style.display = "flex";
  document.body.style.overflow = "hidden";

  // Loads real image data only for the page currently being viewed,
  // plus one page ahead and behind (so the very next swipe/click
  // already has its image ready, without paying the cost for every
  // page in the whole comic up front). Already-loaded pages are
  // left alone — this only ever adds src, never removes it, so nothing
  // has to reload as you move back and forth within the same area.
  // How many pages ahead/behind the current one stay loaded at once.
  // Kept deliberately small and constant regardless of the comic's
  // total length — the earlier version only ever ADDED images to
  // memory as you paged forward and never freed any of them, so a
  // long comic (hundreds of pages) would accumulate hundreds of
  // fully-decoded images simultaneously the further you read,
  // eventually exhausting available memory and crashing — especially
  // on mobile Safari's tighter per-tab memory budget. This keeps
  // memory usage bounded and constant however far into the comic you
  // are, whether it's 10 pages or 1000.
  const LOAD_WINDOW = 1;

  function loadNearbyPageImages(centerPage) {
    const pageEls = stage.querySelectorAll(".reader-page");
    pageEls.forEach((pageEl, i) => {
      const img = pageEl.querySelector(".reader-page-img");
      if (!img) return;
      const withinWindow = i >= centerPage - LOAD_WINDOW && i <= centerPage + LOAD_WINDOW;

      if (img.dataset.spread) {
        // Two-page slide: build the joined image when it comes into
        // range, and free it (revoke the blob) when it goes out.
        const [a, b] = img.dataset.spread.split(",").map(Number);
        if (withinWindow && !img.getAttribute("src") && !img._composing) {
          img._composing = true;
          composeSpreadURL(resolvedPageImages && resolvedPageImages[a], resolvedPageImages && resolvedPageImages[b])
            .then((url) => { if (url) { img._blobURL = url; img.src = url; } })
            .finally(() => { img._composing = false; });
        } else if (!withinWindow && img._blobURL) {
          img.removeAttribute("src");
          URL.revokeObjectURL(img._blobURL);
          img._blobURL = null;
        }
        return;
      }

      if (withinWindow) {
        if (img.dataset.src) {
          img.src = img.dataset.src;
          img.removeAttribute("data-src");
        }
      } else if (img.getAttribute("src") && !img.dataset.src) {
        // Actually frees the decoded image from memory (not just
        // hides it) — moving the URL back into data-src first means
        // loadNearbyPageImages can transparently reload it later if
        // you page back here, exactly like it was never unloaded.
        img.dataset.src = img.getAttribute("src");
        img.removeAttribute("src");
      }
    });
  }

  const stage = document.getElementById("reader-stage");
  loadNearbyPageImages(currentSlide);

  document.querySelectorAll(".reader-page-img").forEach((img) => {
    // Images may still be loading; either way this is safe to call
    // immediately since it just wires up event listeners.
    enableReaderPageZoom(img);
  });

  const track = document.getElementById("reader-track");
  const arrowLeft = document.getElementById("reader-arrow-left");
  const arrowRight = document.getElementById("reader-arrow-right");

  function updateArrowStates() {
    arrowLeft.classList.toggle("reader-arrow-disabled", currentSlide === 0);
    arrowRight.classList.toggle("reader-arrow-disabled", currentSlide === slideCount - 1);
  }

  function goToPage(newPage) {
    const previousImg = stage.querySelectorAll(".reader-page")[currentSlide]?.querySelector(".reader-page-img");
    const leavingPageIndex = currentSlide;

    currentSlide = newPage; // newPage is a slide index
    currentReaderPage = slides[newPage][0];
    ProgressStore.updateLastPage(comicId, currentReaderPage);
    // Reaching the last page is exactly the threshold that already
    // removes a comic from Continue Reading (see continueReadingItems)
    // — without this, that removal happened but nothing ever actually
    // marked it completed, so it silently vanished from Continue
    // Reading without ever appearing in History either, unless the
    // checkmark button was tapped by hand.
    if (newPage === slideCount - 1) {
      ProgressStore.markCompleted(comicId);
    }
    document.getElementById("reader-counter").textContent = counterText(newPage);
    pagingController.goToPage(newPage, true);
    updateArrowStates();

    // Reset zoom on the page being left, so it's back to normal size
    // next time it's viewed — but not until AFTER it's actually
    // slid off-screen (matching the paging transition's duration).
    // Resetting it immediately, before the slide animation plays,
    // caused a jarring instant snap from zoomed-in back to normal
    // size while the page was still fully visible — looked like the
    // whole reader had glitched or reloaded.
    setTimeout(() => {
      // If a quick back-and-forth navigation means the user is once
      // again looking at this same page, leave its zoom alone rather
      // than resetting a page they're actively viewing.
      if (currentSlide !== leavingPageIndex) {
        previousImg?._resetReaderZoom?.();
      }
    }, 300);

    loadNearbyPageImages(newPage);
    // Any image that just got its real src assigned for the first
    // time needs zoom wired up too — already-set-up images are
    // simply skipped since enableReaderPageZoom is idempotent-safe
    // to call again, but to keep it cheap we only do this for pages
    // that could plausibly be new.
    stage.querySelectorAll(".reader-page-img").forEach((img) => {
      if (!img._resetReaderZoom) enableReaderPageZoom(img);
    });
  }

  const pagingController = setupReaderPaging(stage, track, slideCount, {
    getCurrentPage: () => currentSlide,
    onPageChange: goToPage,
  });
  pagingController.goToPage(currentSlide, false);
  updateArrowStates();

  arrowLeft.addEventListener("click", () => {
    if (currentSlide > 0) goToPage(currentSlide - 1);
  });
  arrowRight.addEventListener("click", () => {
    if (currentSlide < slideCount - 1) goToPage(currentSlide + 1);
  });

  // Left/right arrow keys turn pages too, for anyone reading on a
  // computer rather than touch. Also briefly shows the controls, same
  // as a tap or mouse movement, so the page counter is visible
  // whichever way you're navigating. Removed again in closeReader,
  // so this listener doesn't keep firing once you've left the reader.
  function handleReaderKeydown(e) {
    if (e.key === "ArrowRight" && currentSlide < slideCount - 1) {
      goToPage(currentSlide + 1);
      showReaderControls();
    } else if (e.key === "ArrowLeft" && currentSlide > 0) {
      goToPage(currentSlide - 1);
      showReaderControls();
    }
  }
  document.addEventListener("keydown", handleReaderKeydown);
  view._handleReaderKeydown = handleReaderKeydown;

  // Show the arrows + page counter briefly on tap or mouse movement,
  // then fade them back out automatically so they never sit on top
  // of the artwork while just reading.
  let hideControlsTimeout;
  function showReaderControls() {
    view.classList.add("controls-visible");
    clearTimeout(hideControlsTimeout);
    hideControlsTimeout = setTimeout(() => view.classList.remove("controls-visible"), 2200);
  }

  // Tap detection: a real page-turn drag moves the pointer well past
  // a few pixels, so a small, quick pointerdown→pointerup counts as
  // a tap rather than a swipe — tracked independently of the paging
  // system so the two don't interfere with each other.
  let tapStartX = 0;
  let tapStartY = 0;
  let tapStartTime = 0;
  stage.addEventListener("pointerdown", (e) => {
    tapStartX = e.clientX;
    tapStartY = e.clientY;
    tapStartTime = Date.now();
  });
  stage.addEventListener("pointerup", (e) => {
    const movedX = Math.abs(e.clientX - tapStartX);
    const movedY = Math.abs(e.clientY - tapStartY);
    const elapsed = Date.now() - tapStartTime;
    if (movedX < 12 && movedY < 12 && elapsed < 300) {
      showReaderControls();
    }
  });

  // Desktop: show controls when the mouse moves over the reader, so
  // hovering near the edges reveals the arrows. Throttled — mousemove
  // fires very frequently (often 60+ times/second), and re-running
  // the show/hide-timer logic on every single one of those adds up
  // to real, noticeable jank for no benefit, since visually nothing
  // needs to update that often.
  let lastMouseMoveShow = 0;
  view.addEventListener("mousemove", () => {
    const now = Date.now();
    if (now - lastMouseMoveShow > 200) {
      lastMouseMoveShow = now;
      showReaderControls();
    }
  });
  view.addEventListener("mouseleave", () => {
    clearTimeout(hideControlsTimeout);
    view.classList.remove("controls-visible");
  });

  document.getElementById("reader-close").addEventListener("click", () => (window.location.hash = "#/"));
  document.getElementById("reader-fav").addEventListener("click", (e) => {
    ProgressStore.toggleFavorite(comicId);
    e.currentTarget.innerHTML = ProgressStore.isFavorite(comicId) ? ICONS.star : ICONS.starOutline;
  });
  document.getElementById("reader-info").addEventListener("click", () => showInfoCard(comic));
  document.getElementById("reader-spread").addEventListener("click", () => {
    // Switch layout in place, staying on the same page.
    ReaderPrefs.setSpread(!spread);
    openReader(comicId);
  });

  const zoomStep = 0.75;
  function currentPageImage() {
    return stage.querySelectorAll(".reader-page")[currentSlide]?.querySelector(".reader-page-img");
  }
  document.getElementById("reader-zoom-in").addEventListener("click", () => {
    currentPageImage()?._stepReaderZoom?.(zoomStep);
  });
  document.getElementById("reader-zoom-out").addEventListener("click", () => {
    currentPageImage()?._stepReaderZoom?.(-zoomStep);
  });
}

function closeReader() {
  const view = document.getElementById("reader-view");
  view.style.display = "none";
  document.body.style.overflow = "";
  currentReaderComic = null;
  if (view._handleReaderKeydown) {
    document.removeEventListener("keydown", view._handleReaderKeydown);
    view._handleReaderKeydown = null;
  }
  renderLibrary();
}

// ---------- Info card ----------

function showInfoCard(comic) {
  const backdrop = document.getElementById("info-backdrop");
  backdrop.innerHTML = `
    <div class="info-card">
      <div class="info-card-header">
        <div class="info-card-title">${escapeHTML(comic.title)}</div>
        <button class="icon-button pressable" id="info-close" style="width:26px;height:26px;color:var(--text-secondary)">${ICONS.close}</button>
      </div>
      <div class="info-card-meta">${escapeHTML(comic.author)} · ${comic.year}</div>
      <div class="info-card-rule"></div>
      <div class="info-card-synopsis">${escapeHTML(comic.synopsis)}</div>
    </div>`;
  backdrop.classList.add("visible");
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) hideInfoCard();
  });
  document.getElementById("info-close").addEventListener("click", hideInfoCard);
}

function hideInfoCard() {
  document.getElementById("info-backdrop").classList.remove("visible");
}

// ---------- What's New popup ----------

const UPDATE_SEEN_KEY = "comicLibrary.lastSeenVersion";

// Shown once per version bump (see APP_VERSION/CHANGELOG_ITEMS at
// the top of this file) — compares against whatever version was
// last recorded as seen, and does nothing at all if they match, so
// this is silent and invisible on every ordinary visit in between
// updates.
function showUpdatePopupIfNeeded() {
  if (localStorage.getItem(UPDATE_SEEN_KEY) === APP_VERSION) return;

  const backdrop = document.getElementById("info-backdrop");
  backdrop.innerHTML = `
    <div class="info-card">
      <div class="info-card-header">
        <div class="info-card-title">What's New</div>
        <button class="icon-button pressable" id="update-popup-close" style="width:26px;height:26px;color:var(--text-secondary)">${ICONS.close}</button>
      </div>
      <div class="info-card-rule"></div>
      <ul class="update-popup-list">
        ${CHANGELOG_ITEMS.map((item) => `<li>${escapeHTML(item)}</li>`).join("")}
      </ul>
    </div>`;
  backdrop.classList.add("visible");

  function dismiss() {
    localStorage.setItem(UPDATE_SEEN_KEY, APP_VERSION);
    backdrop.classList.remove("visible");
  }
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) dismiss();
  });
  document.getElementById("update-popup-close").addEventListener("click", dismiss);
}

// ---------- Settings sheet ----------

function openSettings() {
  const current = AppearanceStore.get();
  const modes = [
    { id: "system", label: "System", icon: ICONS.circleHalf },
    { id: "light", label: "Light", icon: ICONS.sun },
    { id: "dark", label: "Dark", icon: ICONS.moon },
  ];

  const currentWallpaper = WallpaperStore.get();
  const wallpaperOptions = [
    { id: "none", label: "None" },
    ...WALLPAPER_SLOTS.map((slot) => ({ id: `wallpaper:${slot}`, label: `Wallpaper ${slot}`, slot })),
  ];

  const syncCode = typeof SyncStore !== "undefined" ? SyncStore.getCode() : null;

  document.getElementById("settings-sheet").innerHTML = `
    <div class="sheet-header">
      <div class="sheet-title">SETTINGS</div>
      <button class="sheet-done" id="settings-done">Done</button>
    </div>
    <div class="settings-section-label">Appearance</div>
    <div class="settings-list">
      ${modes
        .map(
          (m) => `
        <div class="settings-row pressable" data-mode="${m.id}">
          ${m.icon}<span>${m.label}</span>
          ${current === m.id ? `<span class="check">${ICONS.check.replace("currentColor", "var(--accent)")}</span>` : ""}
        </div>`
        )
        .join("")}
    </div>
    <div class="settings-section-label">Wallpaper</div>
    <div class="wallpaper-picker">
      ${wallpaperOptions
        .map((opt) => {
          const isSelected = currentWallpaper === opt.id;
          const thumbContent =
            opt.id === "none"
              ? `<div class="wallpaper-swatch-none">${ICONS.xCircle}</div>`
              : `<img src="${wallpaperDisplayURL(opt.slot)}" alt="${escapeHTML(opt.label)}" onerror="this.outerHTML='<div class=&quot;wallpaper-swatch-empty&quot;></div>'">`;
          return `
            <button class="wallpaper-swatch pressable ${isSelected ? "wallpaper-swatch-selected" : ""}" data-wallpaper-id="${opt.id}">
              ${thumbContent}
              ${isSelected ? `<div class="wallpaper-swatch-check">${ICONS.check}</div>` : ""}
              <span class="wallpaper-swatch-label">${escapeHTML(opt.label)}</span>
            </button>`;
        })
        .join("")}
    </div>
    <div class="settings-section-label">Sync Across Devices</div>
    <div class="sync-section">
      ${
        syncCode
          ? `
        <div class="sync-linked">
          <div class="sync-code-label">This device is synced with code:</div>
          <div class="sync-code-display">${escapeHTML(syncCode)}</div>
          <div class="sync-hint">Enter this same code in Settings on another device to link it too.</div>
          <button class="sync-btn sync-btn-secondary pressable" id="sync-unlink">Unlink This Device</button>
        </div>`
          : `
        <div class="sync-unlinked">
          <div class="sync-hint">Link this device to another to keep your reading progress, favorites, and history the same on both.</div>
          <button class="sync-btn pressable" id="sync-start-new">Start Syncing (New Code)</button>
          <div class="sync-or">— or —</div>
          <div class="sync-enter-code-row">
            <input type="text" id="sync-code-input" placeholder="Enter existing code" maxlength="9" autocapitalize="characters" autocomplete="off">
            <button class="sync-btn pressable" id="sync-link-existing">Link</button>
          </div>
        </div>`
      }
      <div class="sync-status" id="sync-status"></div>
    </div>
    <div class="settings-section-label">About</div>
    <div class="settings-about">
      Buddha's Comic Library collects public domain comics for anyone to read, free, with no paywall.
      Sources include the <a href="https://digitalcomicmuseum.com" target="_blank" rel="noopener">Digital Comic Museum</a>
      and <a href="https://comicbookplus.com" target="_blank" rel="noopener">Comic Book Plus</a>.
    </div>
  `;
  document.querySelectorAll(".settings-row[data-mode]").forEach((row) => {
    row.addEventListener("click", () => {
      AppearanceStore.set(row.dataset.mode);
      applyAppearance();
      openSettings();
    });
  });
  document.querySelectorAll(".wallpaper-swatch").forEach((btn) => {
    btn.addEventListener("click", () => {
      WallpaperStore.set(btn.dataset.wallpaperId);
      applyWallpaper();
      openSettings(); // re-render so the checkmark moves to the new selection
    });
  });
  wireUpSyncSection();
  document.getElementById("settings-done").addEventListener("click", closeSettings);
  showSheet("settings");
}

function setSyncStatus(text, isError = false) {
  const el = document.getElementById("sync-status");
  if (!el) return;
  el.textContent = text;
  el.style.color = isError ? "var(--highlight)" : "var(--text-secondary)";
}

function wireUpSyncSection() {
  const startBtn = document.getElementById("sync-start-new");
  const linkBtn = document.getElementById("sync-link-existing");
  const unlinkBtn = document.getElementById("sync-unlink");

  if (startBtn) {
    startBtn.addEventListener("click", async () => {
      startBtn.disabled = true;
      setSyncStatus("Starting sync…");
      const code = await startNewSync();
      if (code) {
        openSettings(); // re-render to show the new code
      } else {
        setSyncStatus("Sync isn't set up yet — see the developer notes in sync.js.", true);
        startBtn.disabled = false;
      }
    });
  }

  if (linkBtn) {
    linkBtn.addEventListener("click", async () => {
      const input = document.getElementById("sync-code-input");
      const code = input.value.trim().toUpperCase();
      if (!code) return;
      linkBtn.disabled = true;
      setSyncStatus("Linking…");
      const success = await linkToExistingCode(code);
      if (success) {
        openSettings();
        renderLibrary(); // reflect any newly-pulled-in progress immediately
      } else {
        setSyncStatus("That code wasn't found, or sync isn't set up yet.", true);
        linkBtn.disabled = false;
      }
    });
  }

  if (unlinkBtn) {
    unlinkBtn.addEventListener("click", () => {
      unlinkSync();
      openSettings();
    });
  }
}

function closeSettings() {
  hideSheet("settings");
}

// ---------- History sheet ----------

// ---------- Manage Images sheet ----------
// The whole point of this screen: upload real cover/page images by
// picking files from your computer, no file paths or JSON editing
// required. Files are stored in IndexedDB and remembered across
// reloads.

function openManageImages() {
  renderManageImagesSheet();
  showSheet("images");
}

function closeManageImages() {
  hideSheet("images");
  // Whatever screen is behind this sheet may now be showing stale
  // covers — re-run the router so newly uploaded images appear
  // immediately instead of only after a manual reload.
  handleRoute();
}

// Every unique (category, subcategory) pair across all comics —
// these are the tiles that can optionally get their own dedicated
// cover art, separate from any individual comic's cover.
function allSubcategories() {
  const seen = new Map();
  ALL_COMICS.forEach((comic) => {
    if (!comic.subcategory) return;
    const key = `${comic.category}::${comic.subcategory}`;
    if (!seen.has(key)) {
      seen.set(key, { category: comic.category, name: comic.subcategory });
    }
  });
  return Array.from(seen.values());
}

// The higher of what comics.json declares for a comic's pageCount
// and how many pages are actually uploaded — so adding pages beyond
// the number originally set (e.g. uploading a 90-page comic 30 at a
// time when comics.json only said pageCount: 30) is recognized
// correctly everywhere: the reader, the upload screen's page count,
// and the export step. Uses this instead of raw comic.pageCount
// throughout.
function effectivePageCount(comic) {
  return Math.max(comic.pageCount || 0, countUploadedPages(comic.id), staticPageCount(comic));
}

function renderManageImagesSheet() {
  const rows = ALL_COMICS.map((comic) => {
    const cover = coverImageURL(comic.id) || comic.coverImage || null;
    const totalPages = effectivePageCount(comic);
    const uploadedPages = resolvePageImages(comic);
    const uploadedCount = uploadedPages ? uploadedPages.filter(Boolean).length : 0;
    const pageCountLabel = `${uploadedCount} of ${totalPages} pages uploaded`;

    return `
      <div class="manage-row" data-comic-id="${comic.id}">
        <div class="manage-row-thumb">
          ${cover ? `<img src="${cover}" alt="">` : `<div class="manage-row-thumb-empty">${ICONS.image}</div>`}
        </div>
        <div class="manage-row-body">
          <div class="manage-row-title">${escapeHTML(comic.title)}</div>
          <div class="manage-row-meta">${pageCountLabel}</div>
          <div class="manage-row-actions">
            <label class="manage-upload-btn pressable">
              ${ICONS.upload} Cover
              <input type="file" accept="image/*" class="manage-file-input" data-comic-id="${comic.id}" data-kind="cover" hidden>
            </label>
            <label class="manage-upload-btn pressable">
              ${ICONS.upload} Pages
              <input type="file" accept="image/*" multiple class="manage-file-input" data-comic-id="${comic.id}" data-kind="pages" hidden>
            </label>
            ${
              cover || uploadedPages
                ? `<button class="manage-clear-btn pressable" data-comic-id="${comic.id}">${ICONS.trash}</button>`
                : ""
            }
          </div>
        </div>
      </div>`;
  }).join("");

  const subcategoryRows = allSubcategories().map(({ category, name }) => {
    const tileCover = subcategoryCoverImageURL(category, name);
    return `
      <div class="manage-row" data-category="${escapeHTML(category)}" data-subname="${escapeHTML(name)}">
        <div class="manage-row-thumb">
          ${tileCover ? `<img src="${tileCover}" alt="">` : `<div class="manage-row-thumb-empty">${ICONS.image}</div>`}
        </div>
        <div class="manage-row-body">
          <div class="manage-row-title">${escapeHTML(name)}</div>
          <div class="manage-row-meta">${escapeHTML(category)} · tile art (optional, separate from any book's own cover)</div>
          <div class="manage-row-actions">
            <label class="manage-upload-btn pressable">
              ${ICONS.upload} Tile Image
              <input type="file" accept="image/*" class="manage-subcat-input" data-category="${escapeHTML(category)}" data-subname="${escapeHTML(name)}" hidden>
            </label>
            ${
              tileCover
                ? `<button class="manage-clear-btn pressable manage-subcat-clear" data-category="${escapeHTML(category)}" data-subname="${escapeHTML(name)}">${ICONS.trash}</button>`
                : ""
            }
          </div>
        </div>
      </div>`;
  }).join("");

  const subcategorySection = subcategoryRows
    ? `
      <div class="settings-section-label" style="margin-top:6px;">Category Tiles</div>
      <div class="manage-intro" style="padding-top:0;">
        Give a subcategory tile (like "Tigger") its own distinct
        image instead of reusing one of its books' covers. Optional —
        leave blank to keep reusing a book cover automatically.
      </div>
      <div class="manage-list">${subcategoryRows}</div>`
    : "";

  const wallpaperRows = WALLPAPER_SLOTS.map((slot) => {
    const url = wallpaperImageURL(slot);
    return `
      <div class="manage-row" data-wallpaper-slot="${slot}">
        <div class="manage-row-thumb">
          ${url ? `<img src="${url}" alt="">` : `<div class="manage-row-thumb-empty">${ICONS.image}</div>`}
        </div>
        <div class="manage-row-body">
          <div class="manage-row-title">Wallpaper ${slot}</div>
          <div class="manage-row-meta">Selectable as a background in Settings</div>
          <div class="manage-row-actions">
            <label class="manage-upload-btn pressable">
              ${ICONS.upload} Image
              <input type="file" accept="image/*" class="manage-wallpaper-input" data-slot="${slot}" hidden>
            </label>
            ${
              url
                ? `<button class="manage-clear-btn pressable manage-wallpaper-clear" data-slot="${slot}">${ICONS.trash}</button>`
                : ""
            }
          </div>
        </div>
      </div>`;
  }).join("");

  const wallpaperSection = `
    <div class="settings-section-label" style="margin-top:6px;">Wallpapers</div>
    <div class="manage-intro" style="padding-top:0;">
      Upload up to ${WALLPAPER_SLOTS.length} background images. Anyone
      visiting the site can then pick one in Settings → Wallpaper —
      the usual card and text styling stays on top, unchanged.
    </div>
    <div class="manage-list">${wallpaperRows}</div>`;

  document.getElementById("images-sheet").innerHTML = `
    <div class="sheet-header">
      <div class="sheet-title">MANAGE IMAGES</div>
      <button class="sheet-done" id="images-done">Done</button>
    </div>
    <div class="manage-intro">
      Pick a cover image and page images for each comic. Selecting
      multiple page files at once orders them by filename, so name
      them like page-1.jpg, page-2.jpg, etc.
      <br><br>
      <strong>Important:</strong> images you upload here only exist in
      this browser. To make them visible to anyone else visiting the
      site, click "Export ZIP" below once you're done uploading. It
      downloads a folder of real image files plus a matching
      comics.json — unzip it, then merge the images/ folder and
      replace data/comics.json in your project before hosting.
    </div>
    <button class="manage-export-btn pressable" id="images-export">${ICONS.upload} Export ZIP</button>
    <label class="manage-intro" style="display:block;margin-top:6px;"><input type="checkbox" id="export-compress" checked> Compress images on export (smaller files)</label>
    <label class="manage-intro" style="display:block;margin-top:6px;"><input type="checkbox" id="export-split" checked> Split into several smaller ZIPs (uncheck for one single ZIP — fine for normal batches, may fail on a huge library)</label>
    <button class="manage-export-btn pressable" id="images-export-all" style="margin-top:8px;">${ICONS.upload} Export everything (compressed, in parts)</button>
    <button class="manage-export-btn pressable" id="images-restore" style="margin-top:8px;">${ICONS.image} Restore from site</button>
    <div class="manage-intro" style="margin-top:6px;">
      <strong>Restore from site</strong> copies images you already
      exported and deployed back into this browser, so they show up
      here and you can keep adding to them. It never overwrites
      anything already stored here.
    </div>
    <div class="settings-section-label">Comics</div>
    <div class="manage-list">${rows}</div>
    ${subcategorySection}
    ${wallpaperSection}
  `;

  document.getElementById("images-done").addEventListener("click", closeManageImages);
  document.getElementById("images-export").addEventListener("click", () => exportAsZip(false));
  document.getElementById("images-export-all").addEventListener("click", () => {
    if (confirm("Re-compress and export EVERYTHING in this browser, split into several ZIPs? Use this once to shrink the whole library.")) exportAsZip(true);
  });
  document.getElementById("images-restore").addEventListener("click", restoreFromSite);

  document.querySelectorAll(".manage-file-input").forEach((input) => {
    input.addEventListener("change", handleImageFileSelected);
  });

  document.querySelectorAll(".manage-clear-btn:not(.manage-subcat-clear):not(.manage-wallpaper-clear)").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await ImageStore.deleteAllForComic(btn.dataset.comicId);
      await loadAllImageURLs();
      renderManageImagesSheet();
    });
  });

  document.querySelectorAll(".manage-subcat-input").forEach((input) => {
    input.addEventListener("change", handleSubcategoryImageSelected);
  });

  document.querySelectorAll(".manage-subcat-clear").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await ImageStore.deleteKey(subcategoryCoverKey(btn.dataset.category, btn.dataset.subname));
      await loadAllImageURLs();
      renderManageImagesSheet();
    });
  });

  document.querySelectorAll(".manage-wallpaper-input").forEach((input) => {
    input.addEventListener("change", handleWallpaperImageSelected);
  });

  document.querySelectorAll(".manage-wallpaper-clear").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await ImageStore.deleteKey(wallpaperKey(btn.dataset.slot));
      await loadAllImageURLs();
      // If the wallpaper being cleared was the currently-selected
      // one, fall back cleanly to the default background instead of
      // leaving the app pointed at an image that no longer exists.
      const selected = WallpaperStore.get();
      if (selected === `wallpaper:${btn.dataset.slot}`) {
        WallpaperStore.set("none");
      }
      applyWallpaper();
      renderManageImagesSheet();
    });
  });
}

async function handleWallpaperImageSelected(e) {
  const input = e.target;
  const slot = input.dataset.slot;
  const file = input.files && input.files[0];
  if (!file) return;
  try {
    // Wallpapers fill the whole screen — unlike small cover
    // thumbnails, they need real resolution to stay sharp, especially
    // on Retina/high-DPI displays where a 1400px image would visibly
    // look soft stretched across a full laptop or phone screen.
    const resized = await resizeImageFile(file, 2400, 0.88);
    await ImageStore.putBlob(wallpaperKey(slot), resized);
  } catch (err) {
    console.error("Wallpaper upload failed:", err);
    alert("Something went wrong processing that image. Try a different file.\n\nDetails: " + (err?.message || err));
  } finally {
    await loadAllImageURLs();
    applyWallpaper(); // in case this slot is the currently-selected wallpaper
    renderManageImagesSheet();
  }
}

async function handleSubcategoryImageSelected(e) {
  const input = e.target;
  const file = input.files && input.files[0];
  if (!file) return;
  try {
    const resized = await resizeImageFile(file, 900, 0.85); // tile art shown small — lower max size is plenty
    await ImageStore.putBlob(subcategoryCoverKey(input.dataset.category, input.dataset.subname), resized);
  } catch (err) {
    console.error("Tile image upload failed:", err);
    alert("Something went wrong processing that image. Try a different file.\n\nDetails: " + (err?.message || err));
  } finally {
    await loadAllImageURLs();
    renderManageImagesSheet();
  }
}

async function handleImageFileSelected(e) {
  const input = e.target;
  const comicId = input.dataset.comicId;
  const kind = input.dataset.kind;
  const files = Array.from(input.files || []);
  if (!files.length) return;

  try {
    if (kind === "cover") {
      setManageRowBusy(comicId, "Processing image…");
      const resized = await resizeImageFile(files[0], 900, 0.85); // covers are shown small too
      await ImageStore.putBlob(`${comicId}:cover`, resized);
    } else {
      // Sort by filename (natural order) so page-2 comes before
      // page-10 — plain alphabetical sort would get this wrong.
      const sorted = naturalSortFiles(files);
      // Continue on from wherever the last batch left off, rather
      // than always starting at page 1 — this is what makes adding
      // a large comic 30 (or however many) pages at a time actually
      // work: uploading a second batch appends after the first
      // instead of overwriting it.
      const comicForCount = ALL_COMICS.find((c) => c.id === comicId);
      const startIndex = Math.max(countUploadedPages(comicId), comicForCount ? staticPageCount(comicForCount) : 0);
      for (let i = 0; i < sorted.length; i++) {
        const pageIndex = startIndex + i;
        // Live progress, since a large batch can genuinely take a
        // while — without this, a slow-but-working upload looks
        // identical to a stuck one.
        setManageRowBusy(comicId, `Processing image ${i + 1} of ${sorted.length} (page ${pageIndex + 1})…`);
        // 1600px keeps pages readable full-screen while cutting a
        // typical multi-MB phone photo down to a few hundred KB.
        const resized = await resizeImageFile(sorted[i], 1600, 0.82);
        await ImageStore.putBlob(`${comicId}:page:${pageIndex}`, resized);
      }
    }
  } catch (err) {
    // Whatever failed — one corrupted file, the browser's storage
    // filling up, anything — this makes sure the person actually
    // finds out, instead of the row silently freezing on "Processing
    // images…" forever with no explanation and no way to retry.
    // Anything that succeeded before the failure (e.g. pages 1-8 of
    // a 12-page batch) is already safely stored, since each image is
    // saved individually as soon as it's ready rather than all at
    // the end.
    console.error("Image upload failed partway through:", err);
    alert(
      "Something went wrong partway through this upload — any images processed before the error are still saved. " +
        "Try again with fewer images at once, or check that each file is a valid image.\n\nDetails: " +
        (err?.message || err)
    );
  } finally {
    // Always runs, success or failure — the row never gets stuck
    // showing "Processing…" indefinitely.
    await loadAllImageURLs();
    renderManageImagesSheet();
  }
}

// Shows a live status message on a comic's row while its images are
// being resized/stored — multi-page uploads can take a while, and
// without this it can look like nothing is happening (or, worse,
// like it's permanently stuck if something goes wrong).
function setManageRowBusy(comicId, statusText) {
  const row = document.querySelector(`.manage-row[data-comic-id="${comicId}"]`);
  if (!row) return;
  const meta = row.querySelector(".manage-row-meta");
  if (meta) meta.textContent = statusText;
}

// Converts every uploaded image (currently only living in this
// browser's IndexedDB) into embedded base64 data directly inside a
// new comics.json — so once that file replaces the real one in the
// project and gets hosted, the images are genuinely part of the
// site and visible to every visitor, not just this browser.

// ---------- Restore deployed images back into this browser ----------
// Images only live in IndexedDB until exported; after deploying, the
// real files sit on the site but a different browser/device (or
// cleared site data) shows nothing in Manage Images. This pulls the
// deployed files back into IndexedDB so uploads can continue from
// where they left off. It finds files by the export's naming
// convention AND by whatever paths comics.json lists.

let lastFetchedPath = null;
async function fetchImageBlob(path) {
  try {
    const res = await fetch(path, { cache: "no-cache" });
    if (!res.ok) return null;
    const blob = await res.blob();
    // A host that answers missing files with an HTML page is a miss.
    if (!blob.type.startsWith("image/")) return null;
    blob._sitePath = path;
    return blob;
  } catch (e) {
    return null;
  }
}

// Tries a base path (no extension) with common image extensions.
async function fetchImageBlobAnyExt(basePath) {
  for (const ext of ["jpg", "jpeg", "png", "webp"]) {
    const blob = await fetchImageBlob(`${basePath}.${ext}`);
    if (blob) return blob;
  }
  return null;
}

async function restoreFromSite() {
  const btn = document.getElementById("images-restore");
  btn.disabled = true;
  const setStatus = (t) => { btn.textContent = t; };
  let restored = 0;

  try {
    const existing = new Set((await ImageStore.getAllEntries()).map(([k]) => k));
    const save = async (key, blob, path) => {
      await ImageStore.putBlob(key, blob);
      if (path) RestoredStore.set(key, path);
      existing.add(key);
      restored++;
    };

    for (const comic of ALL_COMICS) {
      setStatus(`Restoring ${comic.title}…`);

      // Cover
      if (!existing.has(`${comic.id}:cover`)) {
        let blob = comic.coverImage ? await fetchImageBlob(comic.coverImage) : null;
        if (!blob) blob = await fetchImageBlobAnyExt(`images/covers/${comic.id}`);
        if (!blob) blob = await fetchImageBlobAnyExt(`images/covers/${comic.id}-cover`);
        if (!blob) blob = await fetchImageBlobAnyExt(`images/covers/cover-${comic.id}`);
        if (blob) await save(`${comic.id}:cover`, blob, blob._sitePath);
      }

      // Pages: first any paths comics.json lists, then keep probing
      // the conventional page-N.jpg names past the end of that list.
      const listed = staticPageList(comic);
      const BATCH = 6;
      let index = 0;
      let done = false;
      while (!done) {
        const idxs = [];
        for (let i = 0; i < BATCH; i++) idxs.push(index + i);
        const results = await Promise.all(idxs.map(async (i) => {
          if (existing.has(`${comic.id}:page:${i}`)) return "have";
          if (listed[i]) {
            const b1 = await fetchImageBlob(listed[i]);
            if (b1) return b1;
          }
          return await fetchImageBlobAnyExt(`images/pages/${comic.id}/page-${i + 1}`);
        }));
        for (let k = 0; k < idxs.length; k++) {
          const r = results[k];
          if (r && r !== "have") await save(`${comic.id}:page:${idxs[k]}`, r, r._sitePath);
        }
        index += BATCH;
        setStatus(`Restoring ${comic.title}… page ${index}`);
        // Stop once a whole batch is empty beyond the listed pages.
        if (results.every((r) => r === null) && index >= listed.length) done = true;
        if (index > 3000) done = true;
      }

      // Pages restored one at a time into IndexedDB keep memory low
      // for big books; tile art for this comic's subcategory next.
    }

    // Subcategory tile art
    for (const { category, name } of allSubcategories()) {
      const key = subcategoryCoverKey(category, name);
      if (existing.has(key)) continue;
      const rep = ALL_COMICS.find((c) => c.category === category && c.subcategory === name && c.subcategoryCoverImage);
      const safe = `subcat-${category}-${name}`.replace(/[^a-z0-9-]+/gi, "-");
      let blob = rep && rep.subcategoryCoverImage ? await fetchImageBlob(rep.subcategoryCoverImage) : null;
      if (!blob) blob = await fetchImageBlobAnyExt(`images/covers/${safe}`);
      if (blob) await save(key, blob, blob._sitePath);
    }

    // Wallpapers
    for (const slot of WALLPAPER_SLOTS) {
      if (existing.has(wallpaperKey(slot))) continue;
      const blob = await fetchImageBlobAnyExt(`images/wallpapers/wallpaper-${slot}`);
      if (blob) await save(wallpaperKey(slot), blob, blob._sitePath);
    }
  } catch (err) {
    alert("Restore stopped early: " + (err && err.message ? err.message : err));
  } finally {
    await loadAllImageURLs();
    renderManageImagesSheet();
    alert(restored ? `Restored ${restored} image${restored === 1 ? "" : "s"} from the site.` : "Nothing new to restore — no deployed images were found that this browser was missing.");
  }
}

// Re-encodes an image smaller (max side + JPEG quality). Keeps the
// original if re-encoding somehow made it bigger.
async function recompressBlob(blob, maxDim = 1400, quality = 0.7) {
  try {
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bmp, 0, 0, w, h);
    if (bmp.close) bmp.close();
    const out = await new Promise((r) => canvas.toBlob(r, "image/jpeg", quality));
    canvas.width = canvas.height = 0;
    return out && out.size < blob.size ? out : blob;
  } catch (e) {
    return blob;
  }
}

// includeAll=false: only images not already deployed (small, normal).
// includeAll=true: everything in this browser, re-compressed — use to
// shrink the whole library. Either way the output is split into
// several ZIPs (~120 MB each) so no single file gets huge.
async function exportAsZip(includeAll = false) {
  const exportBtn = document.getElementById("images-export");
  const allBtn = document.getElementById("images-export-all");
  exportBtn.disabled = true;
  if (allBtn) allBtn.disabled = true;
  const COMPRESS = document.getElementById("export-compress") ? document.getElementById("export-compress").checked : true;
  const splitBox = document.getElementById("export-split");
  const PART_LIMIT = splitBox && !splitBox.checked ? Infinity : 120 * 1024 * 1024;
  let zipEntries = [];
  let partBytes = 0;
  let partNumber = 0;

  async function flushPart(isLast) {
    if (!zipEntries.length) return;
    partNumber++;
    exportBtn.textContent = `Building part ${partNumber}…`;
    const zipBlob = await createZipBlob(zipEntries);
    const url = URL.createObjectURL(zipBlob);
    const a = document.createElement("a");
    a.href = url;
    a.download = isLast && partNumber === 1 ? "comic-library-export.zip" : `comic-library-export-part-${partNumber}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    // Give the browser a moment before the next download starts.
    await new Promise((r) => setTimeout(r, 1500));
    URL.revokeObjectURL(url);
    zipEntries = [];
    partBytes = 0;
  }

  async function addImage(path, blob) {
    const finalBlob = COMPRESS ? await recompressBlob(blob) : blob;
    const data = await blobToUint8Array(finalBlob);
    zipEntries.push({ path, data });
    partBytes += data.length;
    if (partBytes >= PART_LIMIT) await flushPart(false);
  }

  // Read one blob at a time instead of loading the whole library
  // into memory.
  const storedKeys = new Set(await ImageStore.getAllKeys());
  const blobsByKey = {
    get: (key) => (storedKeys.has(key) ? ImageStore.getBlob(key) : null),
  };
  // "Deployed" = restored from the site, OR already listed in
  // comics.json. Those are skipped in the normal export, so only
  // genuinely new images go into the ZIP.
  const deployedPath = (key, listedPath) => (includeAll ? null : RestoredStore.all()[key] || listedPath || null);

  const updatedComics = [];
  for (const comic of ALL_COMICS) {
    const updated = { ...comic };

        const coverBlob = await blobsByKey.get(`${comic.id}:cover`);
    if (coverBlob && deployedPath(`${comic.id}:cover`, comic.coverImage)) {
      // Already deployed — reference it, don't re-pack it.
      updated.coverImage = deployedPath(`${comic.id}:cover`, comic.coverImage);
    } else if (coverBlob) {
      const filename = `${comic.id}.jpg`;
      await addImage(`images/covers/${filename}`, coverBlob);
      updated.coverImage = `images/covers/${filename}`;
    }

    const totalPages = effectivePageCount(comic);
    if (totalPages !== comic.pageCount) {
      // A batch upload added more pages than comics.json originally
      // declared — correct it in the export so anyone else loading
      // this file (not just this browser) sees the right page count.
      updated.pageCount = totalPages;
    }

    const pagePaths = [];
    const existingStatic = staticPageList(comic);
    let hasAnyPage = false;
    for (let i = 0; i < totalPages; i++) {
      const hasStored = storedKeys.has(`${comic.id}:page:${i}`);
      const pageDeployed = deployedPath(`${comic.id}:page:${i}`, existingStatic[i]);
      const blob = hasStored && !pageDeployed ? await blobsByKey.get(`${comic.id}:page:${i}`) : null;
      if (hasStored && pageDeployed) {
        hasAnyPage = true;
        pagePaths.push(pageDeployed);
      } else if (blob) {
        hasAnyPage = true;
        const filename = `page-${i + 1}.jpg`;
        await addImage(`images/pages/${comic.id}/${filename}`, blob);
        pagePaths.push(`images/pages/${comic.id}/${filename}`);
      } else {
        pagePaths.push(existingStatic[i] || null);
      }
    }
    if (hasAnyPage) {
      updated.pageImages = pagePaths;
      delete updated.pageImageRanges;
    }

    updatedComics.push(updated);
  }

  // Subcategory tile images (e.g. a dedicated "Tigger" image) get
  // saved as their own file and referenced by path on whichever comic
  // represents that subcategory.
  const subcatKeys = [...storedKeys].filter((key) => key.startsWith("subcat::") && key.endsWith(":cover"));
  for (const key of subcatKeys) {
    const match = key.match(/^subcat::(.*)::(.*):cover$/);
    if (!match) continue;
    const [, category, name] = match;
    const groupComics = ALL_COMICS.filter((c) => c.category === category && c.subcategory === name);
    const rep = groupComics.find((c) => c.isSubcategoryCover) || groupComics[0];
    if (!rep) continue;
    const target = updatedComics.find((c) => c.id === rep.id);
    if (!target) continue;
    const tileDeployed = deployedPath(key, rep.subcategoryCoverImage);
    if (tileDeployed) {
      target.isSubcategoryCover = true;
      target.subcategoryCoverImage = tileDeployed;
      continue;
    }
    const blob = await blobsByKey.get(key);
    const safeName = `subcat-${category}-${name}`.replace(/[^a-z0-9-]+/gi, "-");
    const filename = `${safeName}.jpg`;
    await addImage(`images/covers/${filename}`, blob);
    target.isSubcategoryCover = true;
    target.subcategoryCoverImage = `images/covers/${filename}`;
  }

  // Wallpapers — saved to the conventional path other visitors'
  // browsers check as a fallback (see wallpaperDisplayURL), since
  // wallpapers aren't tied to any individual comic the way covers
  // and page images are.
  for (const slot of WALLPAPER_SLOTS) {
    const blob = await blobsByKey.get(wallpaperKey(slot));
    if (blob) {
      await addImage(`images/wallpapers/wallpaper-${slot}.jpg`, blob);
    }
  }

  const jsonText = JSON.stringify(updatedComics, null, 2);
  zipEntries.push({ path: "data/comics.json", data: new TextEncoder().encode(jsonText) });

  await flushPart(true);

  exportBtn.innerHTML = `${ICONS.upload} Export ZIP`;
  exportBtn.disabled = false;
  if (allBtn) allBtn.disabled = false;
  if (partNumber > 1) {
    alert(`Exported in ${partNumber} ZIP files. Unzip all of them and merge every images/ folder into your project. data/comics.json is in the last one (part ${partNumber}) — use that one.`);
  }
}

function openHistory() {
  const comics = historyComics();
  const body = comics.length
    ? `<div class="grid-view">${comics.map(renderHistoryCell).join("")}</div>`
    : emptyStateHTML(ICONS.clock, "No History Yet", "Comics you finish reading will show up here.");
  document.getElementById("history-sheet").innerHTML = `
    <div class="sheet-header">
      <div class="sheet-title">HISTORY</div>
      <button class="sheet-done" id="history-done">Done</button>
    </div>
    ${body}
  `;
  document.getElementById("history-done").addEventListener("click", closeHistory);
  document.querySelectorAll("#history-sheet .cover-art-wrap").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      closeHistory();
      window.location.hash = `#/comic/${el.dataset.comicId}`;
    });
  });
  document.querySelectorAll('#history-sheet [data-action="remove-history"]').forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      ProgressStore.removeFromHistory(btn.dataset.id);
      openHistory(); // re-render so the removed item disappears immediately
    });
  });
  showSheet("history");
}

function closeHistory() {
  hideSheet("history");
}

function showSheet(name) {
  document.getElementById(`${name}-backdrop`).classList.add("visible");
  requestAnimationFrame(() => document.getElementById(`${name}-sheet`).classList.add("visible"));
  document.getElementById(`${name}-backdrop`).onclick = () => hideSheet(name);
}

function hideSheet(name) {
  document.getElementById(`${name}-sheet`).classList.remove("visible");
  document.getElementById(`${name}-backdrop`).classList.remove("visible");
}

// ---------- Appearance ----------

function applyAppearance() {
  const mode = AppearanceStore.get();
  let effective = mode;
  if (mode === "system") {
    effective = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  document.documentElement.setAttribute("data-theme", effective);
}

// Applies whichever wallpaper is currently selected (if any) as the
// app's background. The existing card/UI styling stays exactly as
// it is on top — a semi-transparent scrim (added via the
// has-wallpaper class, see CSS) sits between the photo and the
// content so text and cards stay readable regardless of what's in
// the wallpaper image.
// Rewritten to be as simple and direct as possible: a plain <img>
// tag's src attribute, and a separate scrim <div>'s visibility —
// nothing more exotic than that. The earlier version combined a CSS
// custom property, a multi-layer background-image, and a
// pseudo-element, any one of which could behave inconsistently
// across browsers; a plain <img> is about as basic and universally
// predictable as web content gets.
function applyWallpaper() {
  const img = document.getElementById("wallpaper-img");
  const scrim = document.getElementById("wallpaper-scrim");
  if (!img || !scrim) return;

  const selected = WallpaperStore.get();
  const slot = selected.startsWith("wallpaper:") ? selected.split(":")[1] : null;

  if (slot) {
    const url = wallpaperDisplayURL(slot);
    // Only swap the src if it's actually changed — resetting the
    // same URL can cause an unnecessary reload/flicker in some
    // browsers.
    if (img.getAttribute("src") !== url) {
      img.src = url;
    }
    img.style.display = "block";
    scrim.style.display = "block";
  } else {
    img.style.display = "none";
    img.removeAttribute("src");
    scrim.style.display = "none";
  }
}

// ---------- Menu ----------

function toggleMenu() {
  const backdrop = document.getElementById("menu-backdrop");
  const isVisible = backdrop.classList.contains("visible");
  if (isVisible) {
    backdrop.classList.remove("visible");
    return;
  }
  const manageImagesRow = isAdminMode()
    ? `<div class="settings-row pressable" id="menu-images" style="cursor:pointer;">${ICONS.image}<span>Manage Images</span></div>`
    : "";
  backdrop.innerHTML = `
    <div style="position:fixed;top:56px;right:16px;background:var(--surface);border-radius:12px;overflow:hidden;min-width:190px;box-shadow:0 8px 24px rgba(0,0,0,0.3);">
      ${manageImagesRow}
      <div class="settings-row pressable" id="menu-settings" style="cursor:pointer;">${ICONS.gear}<span>Settings</span></div>
      <div class="settings-row pressable" id="menu-history" style="cursor:pointer;border-top:0.5px solid var(--background);">${ICONS.clock}<span>History</span></div>
    </div>`;
  backdrop.classList.add("visible");
  backdrop.style.background = "transparent";
  backdrop.onclick = (e) => {
    if (e.target === backdrop) backdrop.classList.remove("visible");
  };
  if (isAdminMode()) {
    document.getElementById("menu-images").addEventListener("click", () => {
      backdrop.classList.remove("visible");
      openManageImages();
    });
  }
  document.getElementById("menu-settings").addEventListener("click", () => {
    backdrop.classList.remove("visible");
    openSettings();
  });
  document.getElementById("menu-history").addEventListener("click", () => {
    backdrop.classList.remove("visible");
    openHistory();
  });
}

// ---------- Router ----------

function handleRoute() {
  const hash = window.location.hash || "#/";
  const parts = hash.replace(/^#\//, "").split("/").filter(Boolean);

  if (parts[0] === "comic" && parts[1]) {
    openReader(decodeURIComponent(parts[1]));
    return;
  }
  closeReaderIfOpen();

  if (parts[0] === "category" && parts[1]) {
    renderCategoryGrid(decodeURIComponent(parts[1]));
  } else if (parts[0] === "subcategory" && parts[1] && parts[2]) {
    renderSubcategoryGrid(decodeURIComponent(parts[1]), decodeURIComponent(parts[2]));
  } else {
    document.getElementById("search-input").value = "";
    renderLibrary();
  }
}

function closeReaderIfOpen() {
  const view = document.getElementById("reader-view");
  if (view.style.display !== "none") {
    view.style.display = "none";
    document.body.style.overflow = "";
    currentReaderComic = null;
    if (view._handleReaderKeydown) {
      document.removeEventListener("keydown", view._handleReaderKeydown);
      view._handleReaderKeydown = null;
    }
  }
}

// ---------- Launch animation ----------

function playLaunchAnimation() {
  renderStarburstInto(document.getElementById("launch-burst"));
  renderStarburstInto(document.getElementById("nav-burst"));
  document.getElementById("launch-burst").classList.add("animate");
  document.getElementById("launch-book").classList.add("animate");
  document.getElementById("launch-title").classList.add("animate");

  setTimeout(() => {
    const screen = document.getElementById("launch-screen");
    screen.classList.add("fade-out");
    setTimeout(() => (screen.style.display = "none"), 400);
  }, 1700);
}

// ---------- Init ----------

// ---------- Admin mode gating ----------
// "Manage Images" is a personal setup tool, not something regular
// site visitors need to see. Visiting the site once with ?admin=1 in
// the URL unlocks it permanently on that device (remembered via
// localStorage); everyone else never sees the menu item at all.
const ADMIN_KEY = "comicLibrary.isAdmin";

function isAdminMode() {
  return localStorage.getItem(ADMIN_KEY) === "true";
}

function checkAdminURLFlag() {
  const params = new URLSearchParams(window.location.search);
  if (params.get("admin") === "1") {
    localStorage.setItem(ADMIN_KEY, "true");
  }
}

async function init() {
  checkAdminURLFlag();
  applyAppearance();
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (AppearanceStore.get() === "system") applyAppearance();
  });

  await loadComics();
  await loadAllImageURLs();

  // If this device is linked to a sync code, pick up whatever the
  // OTHER device most recently saved before rendering anything —
  // otherwise this device would keep showing its own last-known
  // state until something changed locally and triggered a push.
  // Silently does nothing if sync isn't linked/configured.
  const linkedCode = typeof SyncStore !== "undefined" ? SyncStore.getCode() : null;
  if (linkedCode && typeof pullProgressFromCloud === "function") {
    const cloudProgress = await pullProgressFromCloud(linkedCode);
    if (cloudProgress !== null) ProgressStore._writeAll(cloudProgress);
  }
  applyWallpaper();

  document.getElementById("btn-menu").addEventListener("click", toggleMenu);
  document.getElementById("search-input").addEventListener("input", (e) => {
    const q = e.target.value;
    if (q.trim()) {
      renderSearch(q);
    } else {
      renderLibrary();
    }
  });

  window.addEventListener("hashchange", handleRoute);
  handleRoute();
  playLaunchAnimation();
  // Timed to appear right after the launch splash fully clears
  // (see playLaunchAnimation: 1700ms display + 400ms fade), rather
  // than popping up underneath it or interrupting the animation.
  setTimeout(showUpdatePopupIfNeeded, 2100);
}

init();