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
 *
 * A query that fails keeps what it would have pruned, which keeps the selection sound: a failed SELECT keeps every
 * region of its predicate, a failed ASK counts as a positive answer. The failures are counted (`errors`).
 *
 * The queries are sent concurrently, at most `concurrency` at once to each endpoint, every endpoint at the same time:
 * the (shape, predicate) pairs, the endpoints of a shape, and the ASK queries of a region (its endpoints and chunks of
 * objects). The result does not depend on it.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import type { SafePromise } from 'result-interface';
import { error, isError, result } from 'result-interface';
import type { IndexEntry, Reach } from './lcg';
import { reachableRegions, reachKey } from './lcg';
import type { Pattern } from './regions';
import { Regions } from './regions';

const CHUNK = 200;

/** The number of queries the ASK reach sends at once to each endpoint (`SHEX_TO_SUMMARY_CONCURRENCY`, 16 by default). */
export const CONCURRENCY = Number(process.env.SHEX_TO_SUMMARY_CONCURRENCY ?? 16);

/** Runs the tasks given to it at most `concurrency` at once, the others waiting in the order they were given. */
export function limiter(concurrency: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async<T>(task: () => Promise<T>): Promise<T> => {
    if (active < concurrency) {
      active++;
    } else {
      // An ending task hands its place over, so that no new task takes it in between.
      await new Promise<void>(resolve => waiting.push(resolve));
    }
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next === undefined) {
        active--;
      } else {
        next();
      }
    }
  };
}

/** Runs a query task for an endpoint, at most `concurrency` at once per endpoint. */
type Run = <T>(endpoint: string, task: () => Promise<T>) => Promise<T>;

/** A limiter per endpoint. */
function perEndpoint(concurrency: number): Run {
  const limiters = new Map<string, <T>(task: () => Promise<T>) => Promise<T>>();
  return (endpoint, task) => {
    let limit = limiters.get(endpoint);
    if (limit === undefined) {
      limit = limiter(concurrency);
      limiters.set(endpoint, limit);
    }
    return limit(task);
  };
}

/** A (shape, predicate) whose reachable regions are pruned. */
interface Pruning {
  readonly shape: string;
  readonly endpoints: readonly string[];
  readonly patterns: readonly Pattern[];
  readonly predicate: string;
  readonly reachable: ReadonlySet<string>;
}

export interface ReachFile {
  readonly created: string;
  readonly entries: readonly { shape: string; predicate: string; regions: readonly string[] }[];
  /** The queries that failed, whose regions were kept. */
  readonly errors?: number;
}

export type Select = (endpoint: string, query: string) => SafePromise<string[]>;
export type Ask = (endpoint: string, query: string) => SafePromise<boolean>;

export async function askReach(
  index: readonly IndexEntry[],
  select: Select = sparqlSelect,
  ask: Ask = sparqlAsk,
  now: () => Date = () => new Date(),
  concurrency: number = CONCURRENCY,
): Promise<ReachFile> {
  const regions = new Regions(index.map(entry => entry.shape));
  const endpoints = new Map(index.map(entry => [ entry.shape.label, entry.endpoints ]));
  const prunings: Pruning[] = [];
  const failures = { count: 0 };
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
      if (reachable.size > 0) {
        prunings.push({ shape: entry.shape.label, endpoints: entry.endpoints, patterns, predicate, reachable });
      }
    }
  }
  const run = perEndpoint(concurrency);
  const entries = await Promise.all(prunings.map(pruning =>
    prune(pruning, regions, endpoints, select, ask, run, failures)));
  return { created: now().toISOString(), entries, errors: failures.count };
}

/** The regions of a (shape, predicate) that the ASK queries keep. */
async function prune(
  pruning: Pruning,
  regions: Regions,
  endpoints: ReadonlyMap<string, readonly string[]>,
  select: Select,
  ask: Ask,
  run: Run,
  failures: { count: number },
): Promise<{ shape: string; predicate: string; regions: string[] }> {
  const { shape, patterns, predicate, reachable } = pruning;
  const found = await Promise.all(pruning.endpoints.map(endpoint =>
    run(endpoint, () => select(endpoint, objectsQuery(patterns, predicate)))));
  const objects = new Map<string, Set<string>>();
  let unknown = false;
  for (const answer of found) {
    if (isError(answer)) {
      failures.count++;
      unknown = true;
      continue;
    }
    for (const object of answer.value) {
      const region = regions.regionOf(object);
      if (region !== undefined && reachable.has(region.iri)) {
        objects.set(region.iri, (objects.get(region.iri) ?? new Set()).add(object));
      }
    }
  }
  if (unknown) {
    // Without every object of the predicate, no region can be ruled out.
    return { shape, predicate, regions: [ ...reachable ].sort() };
  }
  const candidates = [ ...objects.entries() ].sort(([ a ], [ b ]) => a.localeCompare(b));
  const positive = await Promise.all(candidates.map(([ region, objectsOfRegion ]) => {
    const targets = new Set(regions.regions.get(region)!.shapes.flatMap(other => endpoints.get(other)!));
    return anySubject([ ...targets ].sort(), [ ...objectsOfRegion ].sort(), ask, run, failures);
  }));
  return { shape, predicate, regions: candidates.filter((_, i) => positive[i]).map(([ region ]) => region) };
}

/**
 * Whether an endpoint has one of the objects as a subject; a failed ASK query counts as a positive answer. The ASK
 * queries (per endpoint, per chunk of objects) are sent concurrently; once one is positive, those not sent yet are
 * skipped.
 */
async function anySubject(
  endpoints: readonly string[],
  objects: readonly string[],
  ask: Ask,
  run: Run,
  failures: { count: number },
): Promise<boolean> {
  const queries: [string, string][] = [];
  for (const endpoint of endpoints) {
    for (let start = 0; start < objects.length; start += CHUNK) {
      const values = objects.slice(start, start + CHUNK).map(object => `<${object}>`).join(' ');
      queries.push([ endpoint, `ASK { VALUES ?o { ${values} } ?o ?q ?v }` ]);
    }
  }
  let positive = false;
  await Promise.all(queries.map(([ endpoint, query ]) => run(endpoint, async() => {
    if (positive) {
      return;
    }
    const answer = await ask(endpoint, query);
    if (isError(answer)) {
      failures.count++;
    }
    positive ||= isError(answer) || answer.value;
  })));
  return positive;
}

/** The query retrieving the IRI objects of `predicate` for the entities of a shape. */
export function objectsQuery(patterns: readonly Pattern[], predicate: string): string {
  const entity = patterns.map(pattern => 'exact' in pattern ?
    `STR(?x) = ${JSON.stringify(pattern.exact)}` :
    `STRSTARTS(STR(?x), ${JSON.stringify(pattern.prefix)})`).join(' || ');
  return `SELECT DISTINCT ?o WHERE { ?x <${predicate}> ?o FILTER(isIRI(?x) && isIRI(?o) && (${entity})) }`;
}

/** The JSON results of a query, or an error when the request fails, times out or answers an HTTP error. */
async function sparql(endpoint: string, query: string, timeout: number): SafePromise<unknown> {
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/sparql-results+json' },
      body: new URLSearchParams({ query }),
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) {
      return error(new Error(`${endpoint}: HTTP ${response.status} for ${query}`));
    }
    return result(await response.json());
  } catch (cause: unknown) {
    return error(new Error(`${endpoint}: ${String(cause)} for ${query}`));
  }
}

/** The query timeout of the ASK reach, in milliseconds (\`SHEX_TO_SUMMARY_TIMEOUT\`, 10 minutes by default). */
const TIMEOUT = Number(process.env.SHEX_TO_SUMMARY_TIMEOUT ?? 600_000);

export async function sparqlSelect(endpoint: string, query: string): SafePromise<string[]> {
  const results = await sparql(endpoint, query, TIMEOUT);
  if (isError(results)) {
    return results;
  }
  return result((results.value as { results: { bindings: { o: { value: string } }[] } }).results.bindings
    .map(binding => binding.o.value));
}

export async function sparqlAsk(endpoint: string, query: string): SafePromise<boolean> {
  const results = await sparql(endpoint, query, TIMEOUT);
  return isError(results) ? results : result((results.value as { boolean: boolean }).boolean);
}

export function writeReach(path: string, reach: ReachFile): void {
  writeFileSync(path, `${JSON.stringify(reach, null, 2)}\n`);
}

/** The regions kept by the ASK queries, per shape and predicate. */
export function readReach(path: string): Reach {
  const file = JSON.parse(readFileSync(path, 'utf8')) as ReachFile;
  return new Map(file.entries.map(entry => [ reachKey(entry.shape, entry.predicate), new Set(entry.regions) ]));
}
