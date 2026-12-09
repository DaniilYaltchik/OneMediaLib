import rawDictionary from "./googleBooksCategoryDictionary.json";

export type OmlCategoryType = "genre" | "theme" | "demographic";
export interface OmlCanonicalCategory { id: string; name: string; type: OmlCategoryType; }
export interface CategoryDictionary {
  version: string;
  categories: OmlCanonicalCategory[];
  pathMappings: Array<{ paths: string[]; categoryIds: string[]; note?: string }>;
}
export interface NormalizedOmlCategory extends OmlCanonicalCategory {
  source: "google-books";
  sourcePaths: string[];
}
export interface UnmappedGoogleBooksCategory {
  sourcePath: string;
  normalizedPath: string;
  reason: "no-exact-mapping";
}
export interface GoogleBooksNormalizationResult {
  categories: NormalizedOmlCategory[];
  unmapped: UnmappedGoogleBooksCategory[];
  sourceCategories: string[];
  dictionaryVersion: string;
}
export type CustomCategoryOverrides = Record<string, string[]>;

const bundledDictionary = rawDictionary as CategoryDictionary;
export function getBundledCategoryDictionary():CategoryDictionary{return bundledDictionary}

export function normalizeCategoryKey(value: string): string {
  return value.normalize("NFKC")
    .toLocaleLowerCase("en-US")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/&/g, " and ")
    .replace(/[’']/g, "")
    .replace(/\s*\/\s*/g, "/")
    .replace(/\s+/g, " ")
    .trim();
}

function unique<T>(items: T[]): T[] { return [...new Set(items)]; }

function makePathIndex(source: CategoryDictionary): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const entry of source.pathMappings) {
    for (const path of entry.paths) index.set(normalizeCategoryKey(path), entry.categoryIds);
  }
  return index;
}

/**
 * Resolves complete Google Books category paths.
 * No fuzzy/leaf-only guess is made: unknown paths are returned in `unmapped`.
 */
export function normalizeGoogleBooksCategories(
  input: readonly string[] | null | undefined,
  options: {
    overrides?: CustomCategoryOverrides;
    dictionaryOverride?: CategoryDictionary;
  } = {},
): GoogleBooksNormalizationResult {
  const source = options.dictionaryOverride ?? bundledDictionary;
  const byId = new Map(source.categories.map(category => [category.id, category]));
  const pathIndex = makePathIndex(source);
  const overrideIndex = new Map(
    Object.entries(options.overrides ?? {}).map(([path, ids]) => [normalizeCategoryKey(path), ids])
  );
  const sourceCategories = unique((input ?? []).filter(
    (item): item is string => typeof item === "string" && item.trim().length > 0
  ));
  const resolved = new Map<string, NormalizedOmlCategory>();
  const unmapped: UnmappedGoogleBooksCategory[] = [];

  for (const sourcePath of sourceCategories) {
    const normalizedPath = normalizeCategoryKey(sourcePath);
    const ids = overrideIndex.get(normalizedPath) ?? pathIndex.get(normalizedPath);
    if (!ids?.length) {
      unmapped.push({ sourcePath, normalizedPath, reason: "no-exact-mapping" });
      continue;
    }
    for (const id of ids) {
      const canonical = byId.get(id);
      if (!canonical) {
        unmapped.push({ sourcePath, normalizedPath, reason: "no-exact-mapping" });
        continue;
      }
      const existing = resolved.get(id);
      if (existing) existing.sourcePaths = unique([...existing.sourcePaths, sourcePath]);
      else resolved.set(id, { ...canonical, source: "google-books", sourcePaths: [sourcePath] });
    }
  }

  return {
    categories: [...resolved.values()],
    unmapped,
    sourceCategories,
    dictionaryVersion: source.version
  };
}

export function toOmlCategoryProperties(result: GoogleBooksNormalizationResult) {
  const genres = result.categories.filter(item => item.type === "genre");
  const themes = result.categories.filter(item => item.type === "theme");
  return {
    genres: unique(genres.map(item => item.name)),
    themes: unique(themes.map(item => item.name)),
    genreIds: unique(genres.map(item => item.id)),
    themeIds: unique(themes.map(item => item.id))
  };
}

/** Return a validated override to save in OML plugin settings. */
export function createCategoryOverride(
  sourcePath: string,
  canonicalCategoryIds: readonly string[],
  source: CategoryDictionary = bundledDictionary
): CustomCategoryOverrides {
  const knownIds = new Set(source.categories.map(item => item.id));
  const ids = unique([...canonicalCategoryIds]).filter(id => knownIds.has(id));
  if (!ids.length) throw new Error("At least one known OML category ID is required.");
  return { [sourcePath.trim()]: ids };
}

export function getOmlCategoryDictionary(
  source: CategoryDictionary = bundledDictionary
): OmlCanonicalCategory[] {
  return source.categories.map(({ id, name, type }) => ({ id, name, type }));
}
