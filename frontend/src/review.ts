import { reviewAreas, type Region, type Version } from './campus';

const STORAGE_KEY = 'haoli-campus-review-p1';

export type Review = {
  last: { version: Version; id: string } | null;
  notes: Record<string, string>;
  boxes: Partial<Record<Version, Region[]>>;
};

export function regions(review: Review, version: Version) {
  return [...reviewAreas[version], ...(review.boxes[version] ?? [])];
}

export function loadReview(): Review {
  const empty: Review = { last: null, notes: {}, boxes: {} };
  try {
    const input = localStorage.getItem(STORAGE_KEY);
    if (!input) return empty;
    const saved = JSON.parse(input) as Review | null;
    if (saved && saved.notes && saved.boxes && (saved.last === null || [1, 2, 3].includes(saved.last.version))) return saved;
  } catch {
    // The sample remains usable when browser storage is disabled or invalid.
  }
  return empty;
}

export function saveReview(review: Review) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(review));
    return true;
  } catch {
    return false;
  }
}
