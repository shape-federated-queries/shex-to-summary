/**
 * The ASK queries that prune the regions reached by an option admitting IRIs other than a reference (paper,
 * §"ASK queries", `si:Reach`).
 *
 * For a shape `s_i`, a predicate `p` of one of its triple constraints with such an option, and a region `r_R`
 * that the option can reach, the question is whether an object of `p` for an entity of `s_i` is in `ρ_R` and is
 * the subject of a triple in an endpoint of a shape of `R`. It is answered in two steps, the second form of the
 * paper: the IRI objects of `p` for the entities of `s_i` are retrieved from each endpoint of `s_i` and assigned
 * to their region locally (exactly, with the patterns of the regions); then the endpoints of the shapes of each
 * region are asked whether one of these objects is a subject there. A region with no positive answer is removed.
 *
 * Shapes with blank entities are not pruned, since their entities cannot be selected by an IRI filter, which
 * keeps every region for them.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import type { IndexEntry, Reach } from './lcg';
import { reachableRegions, reachKey } from './lcg';
import type { Pattern } from './regions';
import { Regions } from './regions';

const CHUNK = 200;

export interface ReachFile {
  readonly created: string;
  readonly entries: readonly { shape: string; predicate: string; regions: readonly string[] }[];
}

export type Select = (endpoint: string, query: string) => Promise<string[]>;
export type Ask = (endpoint: string, query: string) => Promise<boolean>;

export async function askReach(
  index: readonly IndexEntry[],
  select: Select = sparqlSelect,
  ask: Ask = sparqlAsk,
  now: () => Date = () => new Date(),
): Promise<ReachFile> {
  const regions = new Regions(index.map(entry => entry.shape));
  const endpoints = new Map(index.map(entry => [ entry.shape.label, entry.endpoints ]));
  const entries: { shape: string; predicate: string; regions: string[] }[] = [];
  for (const entry of index) {
    const patterns = regions.entities.get(entry.shape.label)!;
    const blank = entry.shape.target.kind !== 'authority' && entry.shape.stems === undefined;
    if (blank || patterns.length === 0) {
      continue;
    }
    const predicates = new Map<string, Set<string>>();
    for (const constraint of entry.shape.alternatives.flat()) {
      for (const option of constraint.options) {
        if (option.kind === 'reference') {
          continue;
        }
        const reachable = predicates.get(constraint.predicate) ?? new Set<string>();
        for (const region of reachableRegions(regions, option)) {
          reachable.add(region.iri);
        }
        predicates.set(constraint.predicate, reachable);
      }
    }
    for (const [ predicate, reachable ] of [ ...predicates.entries() ].sort(([ a ], [ b ]) => a.localeCompare(b))) {
      if (reachable.size === 0) {
        continue;
      }
      const objects = new Map<string, Set<string>>();
      for (const endpoint of entry.endpoints) {
        for (const object of await select(endpoint, objectsQuery(patterns, predicate))) {
          const region = regions.regionOf(object);
          if (region !== undefined && reachable.has(region.iri)) {
            objects.set(region.iri, (objects.get(region.iri) ?? new Set()).add(object));
          }
        }
      }
      const kept: string[] = [];
      for (const [ region, candidates ] of [ ...objects.entries() ].sort(([ a ], [ b ]) => a.localeCompare(b))) {
        const targets = new Set(regions.regions.get(region)!.shapes.flatMap(shape => endpoints.get(shape) ?? []));
        if (await anySubject([ ...targets ].sort(), [ ...candidates ].sort(), ask)) {
          kept.push(region);
        }
      }
      entries.push({ shape: entry.shape.label, predicate, regions: kept });
    }
  }
  return { created: now().toISOString(), entries };
}

async function anySubject(endpoints: readonly string[], objects: readonly string[], ask: Ask): Promise<boolean> {
  for (const endpoint of endpoints) {
    for (let start = 0; start < objects.length; start += CHUNK) {
      const values = objects.slice(start, start + CHUNK).map(object => `<${object}>`).join(' ');
      if (await ask(endpoint, `ASK { VALUES ?o { ${values} } ?o ?q ?v }`)) {
        return true;
      }
    }
  }
  return false;
}

/** The query retrieving the IRI objects of `predicate` for the entities of a shape. */
export function objectsQuery(patterns: readonly Pattern[], predicate: string): string {
  const entity = patterns.map(pattern => 'exact' in pattern ?
    `STR(?x) = ${JSON.stringify(pattern.exact)}` :
    `STRSTARTS(STR(?x), ${JSON.stringify(pattern.prefix)})`).join(' || ');
  return `SELECT DISTINCT ?o WHERE { ?x <${predicate}> ?o FILTER(isIRI(?x) && isIRI(?o) && (${entity})) }`;
}

async function sparql(endpoint: string, query: string): Promise<unknown> {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/sparql-results+json' },
    body: new URLSearchParams({ query }),
  });
  if (!response.ok) {
    throw new Error(`${endpoint}: HTTP ${response.status} for ${query}`);
  }
  return response.json();
}

export async function sparqlSelect(endpoint: string, query: string): Promise<string[]> {
  const results = await sparql(endpoint, query) as { results: { bindings: { o: { value: string } }[] } };
  return results.results.bindings.map(binding => binding.o.value);
}

export async function sparqlAsk(endpoint: string, query: string): Promise<boolean> {
  return (await sparql(endpoint, query) as { boolean: boolean }).boolean;
}

export function writeReach(path: string, reach: ReachFile): void {
  writeFileSync(path, `${JSON.stringify(reach, null, 2)}\n`);
}

/** The regions kept by the ASK queries, per shape and predicate. */
export function readReach(path: string): Reach {
  const file = JSON.parse(readFileSync(path, 'utf8')) as ReachFile;
  return new Map(file.entries.map(entry => [ reachKey(entry.shape, entry.predicate), new Set(entry.regions) ]));
}
