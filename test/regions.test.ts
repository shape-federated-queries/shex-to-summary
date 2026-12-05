import { error, result } from 'result-interface';
import { describe, expect, it } from 'vitest';
import { askReach, limiter, objectsQuery } from '../lib/ask_reach';
import { buildLcgs } from '../lib/lcg';
import { entities, intersect, Regions } from '../lib/regions';
import { parseShExC, readShapes, type Shape } from '../lib/shapes';

const selector = (authority: string): string =>
  `SELECT ?s WHERE { ?s ?p ?o FILTER(REPLACE(STR(?s), "^([^:/?#]+:(//[^/?#]*)?).*$", "$1") = "${authority}") }`;
const blankSelector = 'SELECT DISTINCT ?s WHERE { ?r <http://p/b> ?s FILTER(isBlank(?s)) }';

/**
 * Three bio2rdf-like shapes: A selects the authority http://bio2rdf.org, B the stem http://bio2rdf.org/chebi:
 * within it, and C the authority http://other.org; D has blank entities referenced from A.
 */
function shapes(): Shape[] {
  return readShapes(parseShExC(`
    PREFIX : <http://s/>
    :A { <http://p/x> IRI * ; <http://p/b> @:D * }
    :B [<http://bio2rdf.org/chebi:>~] AND { <http://p/y> IRI * }
    :C { <http://p/z> [<http://bio2rdf.org/chebi:15>] }
    :D { <http://p/w> . }
  `), [
    { label: 'http://s/A', selector: selector('http://bio2rdf.org') },
    { label: 'http://s/B', selector: selector('http://bio2rdf.org') },
    { label: 'http://s/C', selector: selector('http://other.org') },
    { label: 'http://s/D', selector: blankSelector },
  ]);
}

describe('entities', () => {
  it('reads an authority as the IRI and its continuations by /, ? and #, intersected with the stem', () => {
    const [ a, b, c, d ] = shapes();
    expect(entities(a!)).toEqual([
      { exact: 'http://bio2rdf.org' },
      { prefix: 'http://bio2rdf.org/' },
      { prefix: 'http://bio2rdf.org?' },
      { prefix: 'http://bio2rdf.org#' },
    ]);
    expect(entities(b!)).toEqual([ { prefix: 'http://bio2rdf.org/chebi:' } ]);
    expect(entities(c!)).toHaveLength(4);
    expect(entities(d!)).toEqual([]);
  });

  it('intersects patterns', () => {
    expect(intersect({ prefix: 'http://a/' }, { prefix: 'http://a/b' })).toEqual({ prefix: 'http://a/b' });
    expect(intersect({ prefix: 'http://a/b' }, { prefix: 'http://a/' })).toEqual({ prefix: 'http://a/b' });
    expect(intersect({ prefix: 'http://a/' }, { prefix: 'http://b/' })).toBeUndefined();
    expect(intersect({ exact: 'http://a/x' }, { prefix: 'http://a/' })).toEqual({ exact: 'http://a/x' });
    expect(intersect({ prefix: 'http://b/' }, { exact: 'http://a/x' })).toBeUndefined();
  });
});

describe('Regions', () => {
  const regions = new Regions(shapes());

  it('partitions the IRIs into the regions of A alone, of A and B, and of C', () => {
    expect([ ...regions.regions.values() ].map(region => region.shapes).sort()).toEqual([
      [ 'http://s/A' ],
      [ 'http://s/A', 'http://s/B' ],
      [ 'http://s/C' ],
    ]);
    expect(regions.regionOf('http://bio2rdf.org/chebi:15')!.shapes).toEqual([ 'http://s/A', 'http://s/B' ]);
    expect(regions.regionOf('http://bio2rdf.org/kegg:1')!.shapes).toEqual([ 'http://s/A' ]);
    expect(regions.regionOf('http://bio2rdf.org?q')!.shapes).toEqual([ 'http://s/A' ]);
    expect(regions.regionOf('http://bio2rdf.org.evil/x')).toBeUndefined();
    expect(regions.regionsOfShape('http://s/B').map(region => region.shapes)).toEqual([ [ 'http://s/A', 'http://s/B' ] ]);
  });

  it('finds the regions with an IRI starting with a prefix', () => {
    const shapesWith = (prefix: string): string[][] => regions.regionsWithPrefix(prefix).map(region => [ ...region.shapes ])
      .sort();
    expect(shapesWith('http://bio2rdf.org/chebi:1')).toEqual([ [ 'http://s/A', 'http://s/B' ] ]);
    expect(shapesWith('http://bio2rdf.org/')).toEqual([ [ 'http://s/A' ], [ 'http://s/A', 'http://s/B' ] ]);
    expect(shapesWith('http://bio2rdf.org/k')).toEqual([ [ 'http://s/A' ] ]);
    expect(shapesWith('')).toHaveLength(3);
    expect(shapesWith('http://elsewhere/')).toEqual([]);
  });
});

describe('LCGs with shared regions and blank nodes', () => {
  const index = shapes().map(shape => ({ shape, endpoints: [ `http://e/${shape.label.slice(-1)}` ] }));
  const lcgs = buildLcgs(index);
  const shared = lcgs.regions.find(region => region.shapes.length === 2)!.iri;

  it('gives the shared region as a subject to both shapes, and the blank shape its own label', () => {
    const subjects = (shape: string): string[] => lcgs.lcgs.filter(lcg => lcg.shape === shape && lcg.level === 'coarse')
      .map(lcg => lcg.subject).sort();
    expect(subjects('http://s/A')).toContain(shared);
    expect(subjects('http://s/A')).toHaveLength(2);
    expect(subjects('http://s/B')).toEqual([ shared ]);
    expect(subjects('http://s/D')).toEqual([ 'http://s/D' ]);
    expect(lcgs.blankShapes).toEqual([ 'http://s/D' ]);
  });

  it('reaches the region of an allowed IRI value, and the blank shape through a reference', () => {
    const c = lcgs.lcgs.find(lcg => lcg.shape === 'http://s/C' && lcg.level === 'coarse')!;
    expect(c.triples.filter(triple => triple.includes('<http://p/z>')).map(triple => triple.split(' ')[2]).sort())
      .toEqual([ '<http://bio2rdf.org/chebi:15>', `<${shared}>` ].sort());
    const a = lcgs.lcgs.find(lcg => lcg.shape === 'http://s/A' && lcg.level === 'coarse' && lcg.subject === shared)!;
    expect(a.triples.filter(triple => triple.includes('<http://p/b>')).map(triple => triple.split(' ')[2]))
      .toEqual([ '<http://s/D>' ]);
  });
});

describe('askReach', () => {
  it('keeps the regions whose objects are subjects in an endpoint of the region, and skips blank shapes', async() => {
    const index = shapes().map(shape => ({ shape, endpoints: [ `http://e/${shape.label.slice(-1)}` ] }));
    const regions = new Regions(index.map(entry => entry.shape));
    const shared = regions.regionOf('http://bio2rdf.org/chebi:1')!.iri;
    const queries: string[] = [];
    const reach = await askReach(
      index,
      (endpoint, query) => {
        queries.push(`${endpoint} ${query}`);
        return Promise.resolve(result(endpoint === 'http://e/A' && query.includes('<http://p/x>') ?
          [ 'http://bio2rdf.org/chebi:1', 'http://bio2rdf.org/kegg:2', 'http://nowhere/3' ] :
          []));
      },
      (endpoint, query) => Promise.resolve(result(endpoint === 'http://e/B' &&
        query.includes('<http://bio2rdf.org/chebi:1>'))),
      () => new Date('2026-11-24T00:00:00Z'),
    );
    expect(reach).toEqual({
      created: '2026-11-24T00:00:00.000Z',
      entries: [
        { shape: 'http://s/A', predicate: 'http://p/x', regions: [ shared ] },
        { shape: 'http://s/B', predicate: 'http://p/y', regions: [] },
        { shape: 'http://s/C', predicate: 'http://p/z', regions: [] },
      ],
      errors: 0,
    });
    expect(queries[0]).toBe(`http://e/A ${objectsQuery(regions.entities.get('http://s/A')!, 'http://p/x')}`);
  });

  it('keeps every region of a predicate whose objects cannot be retrieved, and a region whose ASK fails', async() => {
    const index = shapes().map(shape => ({ shape, endpoints: [ `http://e/${shape.label.slice(-1)}` ] }));
    const regions = new Regions(index.map(entry => entry.shape));
    const shared = regions.regionOf('http://bio2rdf.org/chebi:1')!.iri;
    const failedSelect = await askReach(
      index,
      endpoint => Promise.resolve(endpoint === 'http://e/A' ? error(new Error('timeout')) : result([])),
      () => Promise.resolve(result(false)),
      () => new Date('2026-11-24T00:00:00Z'),
    );
    expect(failedSelect.entries[0]).toEqual({
      shape: 'http://s/A',
      predicate: 'http://p/x',
      // Every region an IRI can be in: the bio2rdf IRIs of A only, those shared with B, and those of C.
      regions: [ 'http://bio2rdf.org/kegg:2', 'http://bio2rdf.org/chebi:1', 'http://other.org/x' ]
        .map(iri => regions.regionOf(iri)!.iri).sort(),
    });
    expect(failedSelect.errors).toBe(1);
    const failedAsk = (concurrency: number): ReturnType<typeof askReach> => askReach(
      index,
      (endpoint, query) => Promise.resolve(result(endpoint === 'http://e/A' && query.includes('<http://p/x>') ?
        [ 'http://bio2rdf.org/chebi:1' ] :
        [])),
      () => Promise.resolve(error(new Error('HTTP 500'))),
      () => new Date('2026-11-24T00:00:00Z'),
      concurrency,
    );
    // The region of chebi:1 is shared by A and B, so it is asked to both endpoints. One at a time, the first failure
    // keeps the region and the second ASK is skipped; together, both are sent and fail.
    const sequential = await failedAsk(1);
    expect(sequential.entries[0]).toEqual({ shape: 'http://s/A', predicate: 'http://p/x', regions: [ shared ] });
    expect(sequential.errors).toBe(1);
    const concurrent = await failedAsk(16);
    expect(concurrent.entries[0]).toEqual({ shape: 'http://s/A', predicate: 'http://p/x', regions: [ shared ] });
    expect(concurrent.errors).toBe(2);
  });

  it('gives the same reach at every concurrency, and skips the ASK queries after a positive one', async() => {
    const index = shapes().map(shape => ({ shape, endpoints: [ `http://e/${shape.label.slice(-1)}`, 'http://e/Z' ] }));
    // 450 objects of the region of chebi:1, asked in three chunks to each of its endpoints, sorted: A, B and the shared
    // Z. Only B has one, the last object in sorted order, so the last chunk asked to B is the positive one.
    const objects = Array.from({ length: 450 }, (_, i) => `http://bio2rdf.org/chebi:${i}`);
    const last = [ ...objects ].sort().at(-1)!;
    const reach = async(concurrency: number): Promise<{ reach: Awaited<ReturnType<typeof askReach>>; asked: number }> => {
      let asked = 0;
      const file = await askReach(
        index,
        (endpoint, query) => Promise.resolve(result(endpoint === 'http://e/A' && query.includes('<http://p/x>') ?
          objects :
          [])),
        (endpoint, query) => {
          asked++;
          return Promise.resolve(result(endpoint === 'http://e/B' && query.includes(`<${last}>`)));
        },
        () => new Date('2026-11-24T00:00:00Z'),
        concurrency,
      );
      return { reach: file, asked };
    };
    const one = await reach(1);
    const many = await reach(16);
    expect(many.reach).toEqual(one.reach);
    expect(one.reach.entries.find(entry => entry.shape === 'http://s/A')!.regions).toHaveLength(1);
    // One at a time, the three chunks on A, then those on B up to the positive one, and none on Z.
    expect(one.asked).toBe(6);
    // Together, all nine are sent before any answer.
    expect(many.asked).toBe(9);
  });
});

describe('limiter', () => {
  it('runs at most the given number of tasks at once, the others in the order given', async() => {
    const run = limiter(2);
    const events: string[] = [];
    let active = 0;
    let most = 0;
    const releases: (() => void)[] = [];
    const task = (name: string) => run(async() => {
      active++;
      most = Math.max(most, active);
      events.push(`start ${name}`);
      await new Promise<void>(resolve => releases.push(resolve));
      active--;
      events.push(`end ${name}`);
      return name;
    });
    const all = Promise.all([ task('a'), task('b'), task('c'), task('d') ]);
    await Promise.resolve();
    expect(events).toEqual([ 'start a', 'start b' ]);
    releases.shift()!();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(events).toEqual([ 'start a', 'start b', 'end a', 'start c' ]);
    while (releases.length > 0) {
      releases.shift()!();
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    expect(await all).toEqual([ 'a', 'b', 'c', 'd' ]);
    expect(most).toBe(2);
    expect(events).toEqual([ 'start a', 'start b', 'end a', 'start c', 'end b', 'start d', 'end c', 'end d' ]);
  });

  it('passes the failure of a task on, and frees its place', async() => {
    const run = limiter(1);
    await expect(run(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(await run(() => Promise.resolve(1))).toBe(1);
  });
});
