/**
 * The entities `ent(s)` of the shapes and their regions (paper, Def. "Regions").
 *
 * `ent(s)` is the set of IRIs that the target of `s` can select and that satisfy `C_E`. Both are languages of
 * IRIs given by patterns: a prefix (every IRI starting with it) or an exact IRI.
 * - An authority target `scheme://host` selects the IRIs whose authority is exactly `host`: the IRI
 *   `scheme://host` itself and those continuing with `/`, `?` or `#`. A prefix `scheme://host/` alone would miss
 *   the others, and an `ent(s)` smaller than the IRIs `s` can select would make the source selection unsound.
 * - An IRI stem is a prefix; an unknown target or `C_E` stands for every IRI (the empty prefix).
 * - A blank-node target selects no IRI.
 *
 * The region of an IRI is the set of shapes whose `ent` contains it. For prefix and exact patterns, the regions
 * are found from the patterns themselves: an IRI that is not one of the exact patterns has the region of the
 * longest prefix pattern it extends, and there are always such IRIs, since finitely many longer prefixes cannot
 * cover every continuation of a prefix.
 */
import { createHash } from 'node:crypto';
import type { Shape } from './shapes';

export type Pattern = { readonly prefix: string } | { readonly exact: string };

export interface Region {
  readonly iri: string;
  /** The labels of the shapes of the region, sorted. */
  readonly shapes: readonly string[];
}

export const REGION_NAMESPACE = 'urn:sass:region:';
/** The largest code point, which continues a prefix outside every longer pattern. */
const MAX = '\u{10FFFF}';

/** The language of `ent(s)`, as patterns. */
export function entities(shape: Shape): Pattern[] {
  const selected = selectable(shape);
  const constrained: Pattern[] = shape.stems === undefined ? [ { prefix: '' } ] : shape.stems.map(stem => ({ prefix: stem }));
  return dedupe(selected.flatMap(left => constrained.flatMap((right) => {
    const both = intersect(left, right);
    return both === undefined ? [] : [ both ];
  })));
}

function selectable(shape: Shape): Pattern[] {
  switch (shape.target.kind) {
    case 'blank':
      return [];
    case 'unknown':
      return [ { prefix: '' } ];
    case 'authority': {
      const authority = shape.target.authority;
      return [ { exact: authority }, { prefix: `${authority}/` }, { prefix: `${authority}?` }, { prefix: `${authority}#` } ];
    }
  }
}

/** The intersection of two patterns, a pattern or undefined when empty. */
export function intersect(left: Pattern, right: Pattern): Pattern | undefined {
  if ('exact' in left) {
    return matches(right, left.exact) ? left : undefined;
  }
  if ('exact' in right) {
    return matches(left, right.exact) ? right : undefined;
  }
  if (left.prefix.startsWith(right.prefix)) {
    return left;
  }
  return right.prefix.startsWith(left.prefix) ? right : undefined;
}

export function matches(pattern: Pattern, iri: string): boolean {
  return 'exact' in pattern ? pattern.exact === iri : iri.startsWith(pattern.prefix);
}

function dedupe(patterns: Pattern[]): Pattern[] {
  return [ ...new Map(patterns.map(pattern => [ JSON.stringify(pattern), pattern ])).values() ];
}

export class Regions {
  /** The patterns of `ent(s)` by shape label. */
  public readonly entities: ReadonlyMap<string, readonly Pattern[]>;
  /** The non-empty regions, by IRI. */
  public readonly regions: ReadonlyMap<string, Region>;
  private readonly byShapes = new Map<string, Region>();

  public constructor(shapes: readonly Shape[]) {
    this.entities = new Map(shapes.map(shape => [ shape.label, entities(shape) ]));
    const regions = new Map<string, Region>();
    // Every witness matches the pattern it comes from, so it is the entity of at least one shape.
    for (const witness of this.witnesses()) {
      const region = this.region(this.shapesOf(witness));
      regions.set(region.iri, region);
    }
    this.regions = new Map([ ...regions.entries() ].sort(([ left ], [ right ]) => left.localeCompare(right)));
  }

  /** The labels of the shapes whose `ent` contains the IRI, sorted. */
  public shapesOf(iri: string): string[] {
    return [ ...this.entities.entries() ]
      .filter(([ , patterns ]) => patterns.some(pattern => matches(pattern, iri)))
      .map(([ label ]) => label)
      .sort();
  }

  /** The region of an IRI, or undefined when it is the entity of no shape. */
  public regionOf(iri: string): Region | undefined {
    const members = this.shapesOf(iri);
    return members.length === 0 ? undefined : this.region(members);
  }

  /** `reg(s)`: the regions of a shape. */
  public regionsOfShape(label: string): Region[] {
    return [ ...this.regions.values() ].filter(region => region.shapes.includes(label));
  }

  /**
   * The regions having an IRI that starts with `prefix` (every region for the empty prefix). An IRI `x` starting
   * with `prefix` is an exact pattern, which is a witness starting with `prefix`; or its longest prefix pattern
   * `p` starts with `prefix`, and the witness of `p` does; or `prefix` continues `p`, and then `p` is also the
   * longest prefix pattern of the witness `prefix` + MAX, which has the region of `x`.
   */
  public regionsWithPrefix(prefix: string): Region[] {
    const found = new Map<string, Region>();
    for (const witness of [ ...this.witnesses().filter(witness => witness.startsWith(prefix)), prefix + MAX ]) {
      const region = this.regionOf(witness);
      if (region !== undefined) {
        found.set(region.iri, region);
      }
    }
    return [ ...found.values() ].sort((left, right) => left.iri.localeCompare(right.iri));
  }

  /**
   * One IRI per class of IRIs with the same region: each exact pattern, and each prefix pattern continued by the
   * largest code point, which no longer pattern starts with. Every IRI that is not an exact pattern extends a
   * totally ordered chain of prefix patterns and has the region of the witness of the longest of them.
   */
  private witnesses(): string[] {
    const found = new Set<string>();
    for (const patterns of this.entities.values()) {
      for (const pattern of patterns) {
        found.add('exact' in pattern ? pattern.exact : pattern.prefix + MAX);
      }
    }
    return [ ...found ].sort();
  }

  private region(members: readonly string[]): Region {
    const key = members.join('\n');
    let region = this.byShapes.get(key);
    if (region === undefined) {
      const digest = createHash('sha256').update(key).digest('hex').slice(0, 16);
      region = { iri: `${REGION_NAMESPACE}${digest}`, shapes: [ ...members ] };
      this.byShapes.set(key, region);
    }
    return region;
  }
}
