/**
 * The cases of the readers, the reachable regions and the command line that the other tests do not reach.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { DataFactory } from 'n3';
import { result } from 'result-interface';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { askReach, type ReachFile, readReach, sparqlAsk, sparqlSelect, writeReach } from '../lib/ask_reach';
import { main } from '../lib/cli';
import { DO_NOT_CARE, summarizeIri, summarizeStream, summarizeTerm } from '../lib/fedup';
import { readManifest } from '../lib/index_file';
import { buildLcgs, reachableRegions, reachKey } from '../lib/lcg';
import { intersect, Regions } from '../lib/regions';
import { readShapeIndexFile, writeReachToShapeIndex, writeShapeIndex } from '../lib/shape_index';
import { parseShExC, readShapes, valueTerm } from '../lib/shapes';

const authority = (value: string): string =>
  `SELECT ?s WHERE { ?s ?p ?o FILTER(REPLACE(STR(?s), "^([^:/?#]+:(//[^/?#]*)?).*$", "$1") = "${value}") }`;

/** Two shapes with disjoint stems and one with a single entity. */
function regions(): Regions {
  return new Regions(readShapes(parseShExC(`PREFIX : <http://s/>
    :A [<http://a.org/>~] AND { <http://p/x> . }
    :B [<http://b.org/>~] AND { <http://p/y> . }`)));
}
const iri = (regions_: Regions, value: string): string => regions_.regionOf(value)!.iri;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('reachableRegions, the regions N(c) an option can reach', () => {
  const all = regions();
  const A = iri(all, 'http://a.org/1');
  const B = iri(all, 'http://b.org/1');

  it.each([
    [ 'an allowed IRI of a region', { kind: 'value', value: '<http://a.org/1>' }, [ A ] ],
    [ 'an allowed IRI of no region', { kind: 'value', value: '<http://c.org/1>' }, [] ],
    [ 'an allowed literal', { kind: 'value', value: '"a"' }, [] ],
    [ 'a reference to a shape outside the index', { kind: 'reference', shape: 'http://s/Out' }, [ A, B ].sort() ],
    [ 'a datatype', { kind: 'constraint', constraint: { type: 'NodeConstraint', datatype: 'http://x/d' } }, [] ],
    [ 'LITERAL', { kind: 'constraint', constraint: { type: 'NodeConstraint', nodeKind: 'literal' } }, [] ],
    [ 'BNODE', { kind: 'constraint', constraint: { type: 'NodeConstraint', nodeKind: 'bnode' } }, [] ],
    [ 'IRI', { kind: 'constraint', constraint: { type: 'NodeConstraint', nodeKind: 'iri' } }, [ A, B ].sort() ],
    [ 'a value set of an IRI, a stem and a literal', { kind: 'constraint', constraint: { type: 'NodeConstraint', values: [
      'http://c.org/1', { type: 'IriStem', stem: 'http://b.org/x' }, { value: 'a' } ] } }, [ B ] ],
    [ 'a value set of an IRI of a region', { kind: 'constraint', constraint: { type: 'NodeConstraint', values: [
      'http://a.org/1' ] } }, [ A ] ],
    [ 'a wildcard stem range', { kind: 'constraint', constraint: { type: 'NodeConstraint', values: [
      { type: 'IriStemRange', stem: { type: 'Wildcard' }, exclusions: [ 'http://a.org/1' ] } ] } }, [ A, B ].sort() ],
  ])('reaches the regions of %s', (_, option, expected) => {
    expect(reachableRegions(all, option as Parameters<typeof reachableRegions>[1]).map(region => region.iri).sort())
      .toEqual(expected);
  });

  it('intersects a prefix with an exact IRI', () => {
    expect(intersect({ prefix: 'http://a.org/' }, { exact: 'http://a.org/1' })).toEqual({ exact: 'http://a.org/1' });
    expect(intersect({ prefix: 'http://b.org/' }, { exact: 'http://a.org/1' })).toBeUndefined();
  });

  it('rejects a shape index with a shape twice', () => {
    const [ shape ] = readShapes(parseShExC('PREFIX : <http://s/> :A { <http://p/x> . }'));
    expect(() => buildLcgs([ { shape: shape!, endpoints: [ 'e1' ] }, { shape: shape!, endpoints: [ 'e2' ] } ]))
      .toThrow('a shape label occurs twice in the shape index');
  });
});

describe('readShapes', () => {
  it('reads a schema without shapes, an empty shape, repeated and optional groups, OR and nested shapes', () => {
    expect(readShapes({ type: 'Schema' })).toEqual([]);
    const [ empty, groups ] = readShapes(parseShExC(`PREFIX : <http://s/> PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
      :E { }
      :G { ( :a . | :b . )* ; ( :c . | :d . )? ; :e @:E OR @:G ; :f { :g . } ; :h ["x"@en "1"^^xsd:int "s"] }`));
    expect(empty!.alternatives).toEqual([ [] ]);
    const predicates = groups!.alternatives.map(alternative => alternative.map(constraint => constraint.predicate.slice(9)));
    // The repeated group is one alternative with all its constraints, or none since its minimum is 0; the optional
    // group is either branch, or none.
    expect(predicates).toEqual([
      [ 'a', 'b', 'c', 'e', 'f', 'h' ],
      [ 'a', 'b', 'd', 'e', 'f', 'h' ],
      [ 'a', 'b', 'e', 'f', 'h' ],
      [ 'c', 'e', 'f', 'h' ],
      [ 'd', 'e', 'f', 'h' ],
      [ 'e', 'f', 'h' ],
    ]);
    const options = (predicate: string): unknown => groups!.alternatives[0]!
      .find(constraint => constraint.predicate === `http://s/${predicate}`)!.options;
    expect(options('e')).toEqual([ { kind: 'reference', shape: 'http://s/E' }, { kind: 'reference', shape: 'http://s/G' } ]);
    expect(options('f')).toEqual([ { kind: 'constraint', constraint: { type: 'NodeConstraint', nodeKind: 'nonliteral' } } ]);
    expect(options('h')).toEqual([
      { kind: 'value', value: '"x"@en' },
      { kind: 'value', value: '"1"^^<http://www.w3.org/2001/XMLSchema#int>' },
      { kind: 'value', value: '"s"' },
    ]);
  });

  it.each([
    [ 'a shape without target', ':A { :p . }', [], 'http://s/A: no target' ],
    [ 'an unsupported selector', ':A { :p . }', [ { label: 'http://s/A', selector: 'SELECT ?s WHERE { ?s a :C }' } ],
      'http://s/A: unsupported selector' ],
    [ 'an unsupported shape expression', ':A @:B AND { :p . } :B { }', undefined, 'http://s/A: unsupported shape expression' ],
    [ 'a conjunction of three', ':A [<http://a/>~] AND @:B AND { :p . } :B { }', undefined,
      'http://s/A: unsupported shape expression' ],
    [ 'EXTRA', ':A EXTRA :p { :p . }', undefined, 'http://s/A: unsupported shape keys extra' ],
    [ 'an inverse triple constraint', ':A { ^:p . }', undefined, 'http://s/A: unsupported inverse triple constraint' ],
    [ 'NOT', ':A { :p NOT IRI }', undefined, 'http://s/A: unsupported value expression' ],
  ])('rejects %s', (_, shapes, targets, message) => {
    expect(() => readShapes(parseShExC(`PREFIX : <http://s/> ${shapes}`), targets)).toThrow(message);
  });

  it('rejects a triple expression reference, and a value that is not plain', () => {
    expect(() => readShapes({ type: 'Schema', shapes: [ { type: 'ShapeDecl', id: 'http://s/A',
      shapeExpr: { type: 'Shape', expression: 'http://s/t' } } ] })).toThrow('http://s/A: unsupported triple expression reference http://s/t');
    expect(() => valueTerm({ type: 'IriStem', stem: 'http://a/' })).toThrow('not a plain value');
  });

  it('reads a blank-node target', () => {
    const [ shape ] = readShapes(parseShExC('PREFIX : <http://s/> :A { :p . }'),
      [ { label: 'http://s/A', selector: 'SELECT ?s WHERE { ?r :q ?s FILTER(isBlank(?s)) }' } ]);
    expect(shape!.target).toEqual({ kind: 'blank' });
  });
});

describe('FedUP summary edge cases', () => {
  it('summarizes IRIs without scheme or path, and rejects variables', () => {
    expect(summarizeIri('a.org/x')).toBe(DO_NOT_CARE);
    expect(summarizeIri('http://a.org')).toBe('http://a.org');
    expect(() => summarizeTerm(DataFactory.variable('v'))).toThrow('cannot summarize a Variable');
  });

  it('rejects when the input stream fails', async() => {
    const input = new Readable({ read() {
      this.destroy(new Error('disk'));
    } });
    await expect(summarizeStream(input, 'http://e/')).rejects.toThrow('disk');
  });
});

describe('ASK reach files and endpoints', () => {
  it('stamps the reach with the current time, and skips predicates reaching no region', async() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-28T10:00:00Z'));
    const [ shape ] = readShapes(parseShExC('PREFIX : <http://s/> :A [<http://a.org/>~] AND { :p xsd:string }'
      .replace('PREFIX', 'PREFIX xsd: <http://www.w3.org/2001/XMLSchema#> PREFIX')));
    const reach = await askReach([ { shape: shape!, endpoints: [ 'http://e/' ] } ],
      () => Promise.reject(new Error('unexpected')), () => Promise.reject(new Error('unexpected')));
    expect(reach).toEqual({ created: '2026-11-28T10:00:00.000Z', entries: [], errors: 0 });
  });

  it('asks about the predicates of a shape in order', async() => {
    const [ shape ] = readShapes(parseShExC('PREFIX : <http://s/> :A [<http://a.org/>~] AND { :q IRI ; :p IRI }'));
    const reach = await askReach([ { shape: shape!, endpoints: [ 'http://e/' ] } ],
      () => Promise.resolve(result([])), () => Promise.reject(new Error('unexpected')), () => new Date(0));
    expect(reach.entries).toEqual([
      { shape: 'http://s/A', predicate: 'http://s/p', regions: [] },
      { shape: 'http://s/A', predicate: 'http://s/q', regions: [] },
    ]);
  });

  it('writes and reads a reach file', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'reach-')), 'reach.json');
    writeReach(path, { created: 'now', entries: [ { shape: 'http://s/A', predicate: 'http://p/x', regions: [ 'urn:r' ] } ] });
    expect(readReach(path)).toEqual(new Map([ [ reachKey('http://s/A', 'http://p/x'), new Set([ 'urn:r' ]) ] ]));
  });

  it('queries an endpoint, and gives an error for an HTTP error or a failed request', async() => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ results: { bindings: [ { o: { value: 'http://a.org/1' } } ] } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ boolean: true })))
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockRejectedValueOnce(new Error('refused'))
      .mockResolvedValueOnce(new Response('', { status: 500 }));
    vi.stubGlobal('fetch', fetch);
    expect(await sparqlSelect('http://e/', 'SELECT')).toEqual({ value: [ 'http://a.org/1' ] });
    expect(await sparqlAsk('http://e/', 'ASK')).toEqual({ value: true });
    expect(await sparqlSelect('http://e/', 'SELECT')).toEqual({ error: new Error('http://e/: HTTP 503 for SELECT') });
    expect(await sparqlAsk('http://e/', 'ASK')).toEqual({ error: new Error('http://e/: Error: refused for ASK') });
    expect(await sparqlAsk('http://e/', 'ASK')).toEqual({ error: new Error('http://e/: HTTP 500 for ASK') });
    expect(String((fetch.mock.calls[0] as [ string, { body: URLSearchParams } ])[1].body)).toBe('query=SELECT');
  });

  it('keeps a reach without failure count in a shape index', () => {
    const folder = mkdtempSync(join(tmpdir(), 'index-'));
    writeFileSync(join(folder, 'a.shex'), 'PREFIX : <http://s/> :A { :p . }');
    writeFileSync(join(folder, 'manifest.json'), JSON.stringify({ datasets: [ { name: 'a', endpoint: 'urn:a', shex: 'a.shex' } ] }));
    writeShapeIndex(readManifest(join(folder, 'manifest.json')), join(folder, 'index'), 'urn:i');
    const path = join(folder, 'index', 'shape-index.ttl');
    writeReachToShapeIndex(path, { created: 'then', entries: [] });
    expect(readShapeIndexFile(path).reach).toEqual({ created: 'then', entries: [] });
  });
});

describe('command line', () => {
  /** A manifest of one dataset with data, in a fresh folder. */
  function folder(): string {
    const root = mkdtempSync(join(tmpdir(), 'cli-'));
    writeFileSync(join(root, 'a.shex'), 'PREFIX : <http://s/> :A [<http://a.org/>~] AND { :p IRI }');
    writeFileSync(join(root, 'a.targets.json'), JSON.stringify({ targets: [ { label: 'http://s/A', selector: authority('http://a.org') } ] }));
    writeFileSync(join(root, 'a.nt'), '<http://a.org/1> <http://s/p> <http://a.org/2> .\n');
    writeFileSync(join(root, 'manifest.json'), JSON.stringify({ datasets: [
      { name: 'a', endpoint: 'urn:dataset:a', shex: 'a.shex', targets: 'a.targets.json', data: 'a.nt' },
    ] }));
    return root;
  }
  const output = (): string[] => [];
  const capture = (): string[] => {
    const lines = output();
    vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
      lines.push(String(text));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((text) => {
      lines.push(String(text));
      return true;
    });
    return lines;
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('builds the shape index, the reach into it, the LCGs from it, and the FedUP summary of one dataset', async() => {
    const root = folder();
    const lines = capture();
    vi.stubGlobal('fetch', vi.fn().mockImplementation((_: string, init: { body: URLSearchParams }) =>
      Promise.resolve(new Response(init.body.get('query')!.startsWith('ASK') ?
        JSON.stringify({ boolean: true }) :
        JSON.stringify({ results: { bindings: [ { o: { value: 'http://a.org/2' } } ] } })))));
    const index = join(root, 'index');
    expect(await main([ 'shape-index', '--manifest', join(root, 'manifest.json'), '--out', index ])).toBe(0);
    expect(await main([ 'ask-reach', '--shape-index', join(index, 'shape-index.ttl') ])).toBe(0);
    expect(await main([ 'lcg', '--shape-index', join(index, 'shape-index.ttl'), '--out', join(root, 'lcg') ])).toBe(0);
    expect(await main([ 'ask-reach', '--manifest', join(root, 'manifest.json'), '--out', join(root, 'reach.json') ])).toBe(0);
    expect(await main([ 'lcg', '--manifest', join(root, 'manifest.json'), '--reach', join(root, 'reach.json'),
      '--out', join(root, 'lcg-manifest') ])).toBe(0);
    expect(await main([ 'lcg', '--manifest', join(root, 'manifest.json'), '--out', join(root, 'lcg-open') ])).toBe(0);
    expect(await main([ 'fedup', '--manifest', join(root, 'manifest.json'), '--out', join(root, 'fedup.nq'), '--dataset', 'a' ]))
      .toBe(0);
    expect(lines).toEqual([
      '1 entries\n',
      '1 entries, 0 failed queries\n',
      // The identifier of IRI stays with the reach, which only prunes the regions it reaches.
      '2 LCGs, 1 regions, 1 identifiers\n',
      '1 entries, 0 failed queries\n',
      '2 LCGs, 1 regions, 1 identifiers\n',
      '2 LCGs, 1 regions, 1 identifiers\n',
      '1 quads\n',
    ]);
    expect(readShapeIndexFile(join(index, 'shape-index.ttl')).reach!.entries)
      .toEqual((JSON.parse(readFileSync(join(root, 'reach.json'), 'utf8')) as ReachFile).entries);
    expect(readFileSync(join(root, 'lcg', 'lcg.json'), 'utf8')).toBe(readFileSync(join(root, 'lcg-manifest', 'lcg.json'), 'utf8'));
    expect(readFileSync(join(root, 'fedup.nq'), 'utf8')).toBe('<http://a.org> <http://s/p> <http://a.org> <urn:dataset:a> .\n');
  });

  it.each([
    [ [ 'lcg' ] ],
    [ [ 'shape-index', '--manifest', 'm.json' ] ],
    [ [ 'ask-reach', '--manifest', 'm.json' ] ],
    [ [ 'fedup', '--out', 'x.nq' ] ],
  ])('prints the usage for %o', async(args) => {
    const lines = capture();
    expect(await main(args)).toBe(2);
    expect(lines).toEqual([ 'usage: shex-to-summary shape-index|lcg|ask-reach|fedup (--manifest <file> | --shape-index <file>) [--out <path>]\n' ]);
  });

  it('rejects an unknown command, an unknown dataset and a dataset without data', async() => {
    const root = folder();
    const lines = capture();
    expect(await main([ 'other' ])).toBe(2);
    expect(lines).toEqual([ 'unknown command other\n' ]);
    await expect(main([ 'fedup', '--manifest', join(root, 'manifest.json'), '--out', 'x', '--dataset', 'b' ]))
      .rejects.toThrow('no dataset b in the manifest');
    writeFileSync(join(root, 'manifest.json'), JSON.stringify({ datasets: [ { name: 'a', endpoint: 'urn:a', shex: 'a.shex' } ] }));
    await expect(main([ 'fedup', '--manifest', join(root, 'manifest.json'), '--out', 'x' ]))
      .rejects.toThrow('a: no data in the manifest');
  });

  it('runs as a process, exiting with the code of the command, or 1 on an error', () => {
    const cli = join(__dirname, '..', 'lib', 'cli.ts');
    const unknown = spawnSync('bun', [ cli, 'other' ], { encoding: 'utf8' });
    expect([ unknown.status, unknown.stderr ]).toEqual([ 2, 'unknown command other\n' ]);
    const failed = spawnSync('bun', [ cli, 'fedup', '--manifest', '/nonexistent/m.json', '--out', 'x' ], { encoding: 'utf8' });
    expect([ failed.status, failed.stderr ]).toEqual([ 1, "Error: ENOENT: no such file or directory, open '/nonexistent/m.json'\n" ]);
  });
});
