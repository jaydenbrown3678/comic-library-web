// ==========================================================
// ImageStore — stores actual uploaded image files in the
// browser's IndexedDB (built for storing files/blobs, unlike
// localStorage which is text-only and capped around 5-10MB).
//
// Images persist across reloads, tied to whichever comic they
// were uploaded for. No file paths, no JSON editing — the user
// just picks files and this handles the rest.
// ==========================================================

const DB_NAME = "comicLibraryImages";
const DB_VERSION = 1;
const STORE_NAME = "images";

// Resizes and re-compresses an image before it's ever stored.
// Uploaded files are often full-resolution phone photos (several MB
// each) — completely unnecessary for reading on a phone/laptop
// screen, and it's what makes IndexedDB storage, exported
// comics.json file size, and page-load time all balloon. Shrinking
// to a sensible max dimension and moderate JPEG quality cuts most
// images down to a fraction of their original size with no visible
// quality loss for this purpose.
function resizeImageFile(file, maxDimension = 1600, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const objectURL = URL.createObjectURL(file);

    // If the image's load/error events never fire for any reason —
    // an unusual file, a browser quirk, anything — this used to hang
    // forever with zero feedback: no success, no error, nothing.
    // From the outside that's indistinguishable from "the upload
    // button doesn't do anything," which is exactly the situation
    // this is here to rule out. A stuck upload now surfaces as a
    // clear, catchable error after a few seconds instead.
    const timeoutId = setTimeout(() => {
      URL.revokeObjectURL(objectURL);
      reject(new Error("Timed out loading the image — it may be corrupted, an unsupported format, or too large."));
    }, 8000);

    function cleanup() {
      clearTimeout(timeoutId);
    }

    img.onload = () => {
      cleanup();
      URL.revokeObjectURL(objectURL);

      let { width, height } = img;
      if (width > maxDimension || height > maxDimension) {
        if (width >= height) {
          height = Math.round((height / width) * maxDimension);
          width = maxDimension;
        } else {
          width = Math.round((width / height) * maxDimension);
          height = maxDimension;
        }
      }

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      // JPEG has no transparency — without this, any transparent area
      // in a source PNG (very common in images from the web) silently
      // renders as solid BLACK once flattened to JPEG, since an empty
      // canvas defaults to transparent black and only the color
      // channels survive the flatten, not the alpha. Filling white
      // first means transparent regions become white instead, which
      // is virtually always the better default.
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);

      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error("Canvas produced no blob"))),
        "image/jpeg",
        quality
      );
    };
    img.onerror = () => {
      cleanup();
      URL.revokeObjectURL(objectURL);
      reject(new Error("Failed to load image for resizing"));
    };
    img.src = objectURL;
  });
}

let dbPromise = null;

function openImageDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  // If opening ever fails, don't leave that failure cached forever —
  // without this, a single early failure (even a brief, one-off one)
  // would silently doom every future upload for the rest of the
  // session, since the next call would just keep returning this same
  // already-rejected promise instead of trying again.
  dbPromise.catch(() => {
    dbPromise = null;
  });
  return dbPromise;
}

// Images restored from the deployed site are already hosted, so
// Export ZIP skips their file data (keeping the ZIP small) and just
// references the path they came from. Maps storage key -> site path.
// A fresh upload to the same key removes it, so new work still exports.
const RestoredStore = {
  KEY: "comicLibrary.restoredImages",
  all() {
    try { return JSON.parse(localStorage.getItem(this.KEY)) || {}; } catch (e) { return {}; }
  },
  set(key, path) {
    const m = this.all(); m[key] = path;
    try { localStorage.setItem(this.KEY, JSON.stringify(m)); } catch (e) {}
  },
  remove(key) {
    const m = this.all();
    if (key in m) { delete m[key]; try { localStorage.setItem(this.KEY, JSON.stringify(m)); } catch (e) {} }
  },
};

const ImageStore = {
  // Cover key: "<comicId>:cover"
  // Page key:  "<comicId>:page:<index>" (0-based)

  async putBlob(key, blob) {
    RestoredStore.remove(key);
    const db = await openImageDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(blob, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async deleteKey(key) {
    RestoredStore.remove(key);
    const db = await openImageDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  // Deletes every stored image (cover + all pages) belonging to one comic.
  async deleteAllForComic(comicId) {
    const db = await openImageDB();
    const all = await this.getAllEntries();
    const keysToDelete = all
      .map(([key]) => key)
      .filter((key) => key === `${comicId}:cover` || key.startsWith(`${comicId}:page:`));
    keysToDelete.forEach((key) => RestoredStore.remove(key));
    const tx = db.transaction(STORE_NAME, "readwrite");
    keysToDelete.forEach((key) => tx.objectStore(STORE_NAME).delete(key));
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  // Returns every [key, blob] pair currently stored.
  // Lightweight alternatives to getAllEntries() for big libraries:
  // list keys only, then read one blob at a time when needed.
  async getAllKeys() {
    const db = await openImageDB();
    return new Promise((resolve, reject) => {
      const req = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAllKeys();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  },

  async getBlob(key) {
    const db = await openImageDB();
    return new Promise((resolve, reject) => {
      const req = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  },

  async getAllEntries() {
    const db = await openImageDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const entries = [];
      const cursorRequest = store.openCursor();
      cursorRequest.onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          entries.push([cursor.key, cursor.value]);
          cursor.continue();
        } else {
          resolve(entries);
        }
      };
      cursorRequest.onerror = () => reject(cursorRequest.error);
    });
  },
};

// In-memory map of key -> object URL, rebuilt from IndexedDB on
// startup and kept in sync as images are added/removed. Render
// functions read from this synchronously instead of awaiting
// IndexedDB on every single cover/page render.
const IMAGE_URLS = new Map();

async function loadAllImageURLs() {
  IMAGE_URLS.forEach((url) => URL.revokeObjectURL(url));
  IMAGE_URLS.clear();
  const entries = await ImageStore.getAllEntries();
  for (const [key, blob] of entries) {
    IMAGE_URLS.set(key, URL.createObjectURL(blob));
  }
  // The wallpaper background holds onto a specific blob URL string
  // via a CSS custom property — since every URL above was just
  // revoked and replaced with a fresh one, that previously-applied
  // background is now silently pointing at a dead URL unless it's
  // explicitly refreshed here too. Guarded since applyWallpaper is
  // defined later, in app.js — this runs fine after both files have
  // loaded, but would fail if somehow called before that.
  if (typeof applyWallpaper === "function") applyWallpaper();
}

function coverImageURL(comicId) {
  return IMAGE_URLS.get(`${comicId}:cover`) || null;
}

// Subcategory tiles (e.g. "Tigger" within "Winnie the Pooh") can have
// their own dedicated image, separate from any individual comic's
// cover — this key format mirrors that: "subcat::<category>::<name>".
function subcategoryCoverKey(category, name) {
  return `subcat::${category}::${name}:cover`;
}

function subcategoryCoverImageURL(category, name) {
  return IMAGE_URLS.get(subcategoryCoverKey(category, name)) || null;
}

// Background wallpapers, selectable in Settings. Starting with 3
// slots (numbered 1-3) — a fixed, small set rather than an open-ended
// upload list, since wallpapers are meant to be a handful of curated
// options, not something that grows unbounded like comic pages.
const WALLPAPER_SLOTS = [1, 2, 3];

function wallpaperKey(slot) {
  return `wallpaper:${slot}:image`;
}

function wallpaperImageURL(slot) {
  return IMAGE_URLS.get(wallpaperKey(slot)) || null;
}

// Used specifically where a wallpaper actually needs to be shown
// (the Settings picker, and applying the background itself) — falls
// back to the conventional exported file path when nothing's in
// this browser's IndexedDB, so a wallpaper an admin uploaded and
// exported still works correctly for every other visitor, not just
// the admin's own browser. wallpaperImageURL() above stays
// IndexedDB-only, since the admin upload panel specifically needs
// to know "has anything actually been uploaded in THIS browser" —
// falling back to a guessed path there would make an un-uploaded
// slot look populated.
function wallpaperDisplayURL(slot) {
  return wallpaperImageURL(slot) || `images/wallpapers/wallpaper-${slot}.jpg`;
}

// Returns an ordered array of page image URLs for a comic, or null
// if no pages have been uploaded yet.
function pageImageURLs(comicId, pageCount) {
  const urls = [];
  let hasAny = false;
  for (let i = 0; i < pageCount; i++) {
    const url = IMAGE_URLS.get(`${comicId}:page:${i}`);
    if (url) hasAny = true;
    urls.push(url || null);
  }
  return hasAny ? urls : null;
}

// Counts how many pages are actually stored for a comic, regardless
// of what comics.json says its pageCount is — used so a second (or
// third...) batch of page uploads continues on after whatever's
// already there instead of overwriting from page 1 again. Scans for
// the highest stored page index rather than assuming pages were
// stored contiguously from 0, so it's still correct even if a batch
// was uploaded out of order or with gaps.
function countUploadedPages(comicId) {
  const prefix = `${comicId}:page:`;
  let highestIndex = -1;
  for (const key of IMAGE_URLS.keys()) {
    if (key.startsWith(prefix)) {
      const index = parseInt(key.slice(prefix.length), 10);
      if (!Number.isNaN(index) && index > highestIndex) highestIndex = index;
    }
  }
  return highestIndex + 1;
}

// Natural sort so "page2.jpg" sorts before "page10.jpg" (plain
// alphabetical sort would put page10 before page2).
function naturalSortFiles(files) {
  return [...files].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })
  );
}