/**
 * The LCGs of a shape index (paper, Def. "LCGs of a shape index").
 *
 * - `subj(s) = reg(s) ∪ {n_s | t can select a blank node}`, where `n_s` is the label of the shape.
 * - `obj(τ) = ⋃ obj(c)` over the options `c` of the triple constraint `τ = (p, C_O, r)`:
 *   a reference `@s_k` to a shape of the index gives `subj(s_k)`; a single allowed value `v` gives
 *   `{v} ∪ N(c)`; any other option gives `{ι_{C_O}} ∪ N(c)`, where the identifier `ι_{C_O}` is shared by
 *   every triple constraint with the same `C_O`, and `N(c)` is the set of regions that `c` can reach.
 * - `π(u, s)`: the triples `(u, p, o)` for every triple constraint of `s` and `o ∈ obj(τ)`, and the constraints
 *   `u ↦ s` and `ι_{C_O} ↦ C_O`.
 * - Coarse: one LCG per subject `u` of a shape, over all its alternatives. Refined: one per subject and
 *   alternative.
 * - `Ψ(SI)`: each LCG is stored by the endpoints of its shape.
 *
 * `reach` restricts `N(c)` of the options admitting IRIs other than references to the regions kept by the ASK
 * queries (`si:Reach`), per shape and predicate.
 */
import { createHash } from 'node:crypto';
import type { NodeConstraint } from 'shexj';
import type { Pattern, Region } from './regions';
import { Regions } from './regions';
import type { Option, Shape, TripleConstraint } from './shapes';

export const LCG_NAMESPACE = 'urn:sass:lcg:';
export const IDENTIFIER_NAMESPACE = 'urn:sass:id:';

export interface IndexEntry {
  readonly shape: Shape;
  readonly endpoints: readonly string[];
}

export type Level = 'coarse' | 'refined';

export interface Lcg {
  readonly iri: string;
  readonly level: Level;
  readonly shape: string;
  /** The index of the alternative of a refined LCG, null for a coarse one. */
  readonly alternative: number | null;
  readonly subject: string;
  readonly endpoints: readonly string[];
  /** The triples of its KG, in N-Triples syntax (without the final dot). */
  readonly triples: readonly string[];
  /** The identifiers of its KG. */
  readonly identifiers: readonly string[];
}

export interface Lcgs {
  readonly lcgs: readonly Lcg[];
  /** The constraint `C_O` of each identifier: its options. */
  readonly identifiers: Readonly<Record<string, readonly Option[]>>;
  readonly regions: readonly Region[];
  /** `ent(s)` of each shape, to find the region of an IRI. */
  readonly entities: Readonly<Record<string, readonly Pattern[]>>;
  /** Whether each shape can select blank nodes. */
  readonly blankShapes: readonly string[];
}

/** (shape label, predicate) -> region IRIs kept by the ASK queries. */
export type Reach = ReadonlyMap<string, ReadonlySet<string>>;

export function reachKey(shape: string, predicate: string): string {
  return `${shape} ${predicate}`;
}

export function buildLcgs(index: readonly IndexEntry[], reach: Reach = new Map()): Lcgs {
  const shapes = new Map(index.map(entry => [ entry.shape.label, entry.shape ]));
  if (shapes.size !== index.length) {
    throw new Error('a shape label occurs twice in the shape index');
  }
  const regions = new Regions(index.map(entry => entry.shape));
  const builder = new Builder(shapes, regions, reach);
  const lcgs: Lcg[] = [];
  for (const entry of index) {
    for (const subject of builder.subjects(entry.shape.label)) {
      lcgs.push(builder.lcg(entry, subject, null));
      entry.shape.alternatives.forEach((_, alternative) => lcgs.push(builder.lcg(entry, subject, alternative)));
    }
  }
  return {
    lcgs,
    identifiers: Object.fromEntries([ ...builder.identifiers.entries() ].sort(([ a ], [ b ]) => a.localeCompare(b))),
    regions: [ ...regions.regions.values() ],
    entities: Object.fromEntries(regions.entities),
    blankShapes: index.filter(entry => canSelectBlank(entry.shape)).map(entry => entry.shape.label).sort(),
  };
}

/**
 * Whether a shape can have blank entities: its target can select blank nodes, and `C_E` admits them (an IRI
 * stem only admits IRIs).
 */
function canSelectBlank(shape: Shape): boolean {
  return (shape.target.kind === 'blank' || shape.target.kind === 'unknown') && shape.stems === undefined;
}

class Builder {
  public readonly identifiers = new Map<string, readonly Option[]>();

  public constructor(
    private readonly shapes: ReadonlyMap<string, Shape>,
    private readonly regions: Regions,
    private readonly reach: Reach,
  ) {}

  /** `subj(s)`. */
  public subjects(label: string): string[] {
    const shape = this.shapes.get(label)!;
    const found = this.regions.regionsOfShape(label).map(region => region.iri);
    return canSelectBlank(shape) ? [ ...found, label ] : found;
  }

  public lcg(entry: IndexEntry, subject: string, alternative: number | null): Lcg {
    const { shape } = entry;
    const constraints = alternative === null ? shape.alternatives.flat() : shape.alternatives[alternative]!;
    const triples = new Set<string>();
    const identifiers = new Set<string>();
    for (const constraint of constraints) {
      for (const object of this.objects(shape, constraint)) {
        triples.add(`<${subject}> <${constraint.predicate}> ${object}`);
        if (object.startsWith(`<${IDENTIFIER_NAMESPACE}`)) {
          identifiers.add(object.slice(1, -1));
        }
      }
    }
    const level: Level = alternative === null ? 'coarse' : 'refined';
    const key = [ level, shape.label, String(alternative), subject ].join('\n');
    return {
      iri: `${LCG_NAMESPACE}${createHash('sha256').update(key).digest('hex').slice(0, 16)}`,
      level,
      shape: shape.label,
      alternative,
      subject,
      endpoints: [ ...entry.endpoints ].sort(),
      triples: [ ...triples ].sort(),
      identifiers: [ ...identifiers ].sort(),
    };
  }

  /** `obj(τ)`, in N-Triples syntax. */
  private objects(shape: Shape, constraint: TripleConstraint): string[] {
    const found = new Set<string>();
    for (const option of constraint.options) {
      if (option.kind === 'reference' && this.shapes.has(option.shape)) {
        for (const subject of this.subjects(option.shape)) {
          found.add(`<${subject}>`);
        }
        continue;
      }
      if (option.kind === 'value') {
        found.add(option.value);
      } else {
        found.add(`<${this.identifier(constraint.options)}>`);
      }
      for (const region of this.reachable(shape, constraint.predicate, option)) {
        found.add(`<${region.iri}>`);
      }
    }
    return [ ...found ].sort();
  }

  /** `ι_{C_O}`, shared by the triple constraints with the same options. */
  private identifier(options: readonly Option[]): string {
    const canonical = JSON.stringify(options.map(option => canonicalize(option)).sort());
    const iri = `${IDENTIFIER_NAMESPACE}${createHash('sha256').update(canonical).digest('hex').slice(0, 16)}`;
    this.identifiers.set(iri, options);
    return iri;
  }

  /** `N(c)`, restricted by the ASK queries for an option admitting IRIs other than a reference. */
  private reachable(shape: Shape, predicate: string, option: Option): Region[] {
    const found = reachableRegions(this.regions, option);
    const kept = this.reach.get(reachKey(shape.label, predicate));
    return kept === undefined ? found : found.filter(region => kept.has(region.iri));
  }
}

/** The regions an option can reach: those having an IRI that the option admits. */
export function reachableRegions(regions: Regions, option: Option): Region[] {
  switch (option.kind) {
    case 'value': {
      if (!option.value.startsWith('<')) {
        return [];
      }
      const region = regions.regionOf(option.value.slice(1, -1));
      return region === undefined ? [] : [ region ];
    }
    case 'reference':
      // A reference to a shape outside the index: its objects can be any IRI.
      return regions.regionsWithPrefix('');
    case 'constraint':
      return reachableByConstraint(regions, option.constraint);
  }
}

function reachableByConstraint(regions: Regions, constraint: NodeConstraint): Region[] {
  if (constraint.datatype !== undefined || constraint.nodeKind === 'literal' || constraint.nodeKind === 'bnode') {
    return [];
  }
  if (constraint.values !== undefined) {
    const found = new Map<string, Region>();
    for (const value of constraint.values) {
      for (const region of reachableByValue(regions, value)) {
        found.set(region.iri, region);
      }
    }
    return [ ...found.values() ];
  }
  // IRI, NONLITERAL, no value expression, or string facets on IRIs: every region (an over-approximation for
  // facets, which keeps every link).
  return regions.regionsWithPrefix('');
}

function reachableByValue(regions: Regions, value: NonNullable<NodeConstraint['values']>[number]): Region[] {
  if (typeof value === 'string') {
    const region = regions.regionOf(value);
    return region === undefined ? [] : [ region ];
  }
  if ('type' in value && (value.type === 'IriStem' || value.type === 'IriStemRange')) {
    const { stem } = value as { stem: unknown };
    // A wildcard stem range admits every IRI; exclusions are ignored, which only keeps more regions.
    return regions.regionsWithPrefix(typeof stem === 'string' ? stem : '');
  }
  return [];
}

function canonicalize(option: Option): string {
  return JSON.stringify(option, (_, value: unknown) => value !== null && typeof value === 'object' && !Array.isArray(value) ?
    Object.fromEntries(Object.entries(value).sort(([ a ], [ b ]) => a.localeCompare(b))) :
    value);
}

/** The N-Quads of the LCGs of a level, one named graph per LCG. */
export function toNQuads(lcgs: Lcgs, level: Level): string {
  return lcgs.lcgs
    .filter(lcg => lcg.level === level)
    .flatMap(lcg => lcg.triples.map(triple => `${triple} <${lcg.iri}> .\n`))
    .join('');
}
