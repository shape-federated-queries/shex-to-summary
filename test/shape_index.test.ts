import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readManifest, shapeIndex } from '../lib/index_file';
import { buildLcgs, reachKey } from '../lib/lcg';
import { closeSchema, readShapeIndex, readShapeIndexFile, writeReachToShapeIndex, writeShapeIndex } from '../lib/shape_index';
import { parseShExC } from '../lib/shapes';

const PREFIXES = 'PREFIX ex: <http://example.org/> PREFIX foaf: <http://xmlns.com/foaf/0.1/>';
const USERS = `${PREFIXES} ex:UserShape [<http://e1.example/user/>~] AND { foaf:knows IRI * ; ex:hobby @ex:HobbyShape * }`;
const HOBBIES = `${PREFIXES} ex:HobbyShape [<http://e2.example/hobby/>~] AND { foaf:name . }`;

/** A manifest of two open schemas in a fresh folder, the second with targets. */
function manifest(): { folder: string; path: string } {
  const folder = mkdtempSync(join(tmpdir(), 'shape-index-'));
  writeFileSync(join(folder, 'e1.shex'), USERS);
  writeFileSync(join(folder, 'e2.shex'), HOBBIES);
  writeFileSync(join(folder, 'e2.targets.json'), JSON.stringify({ targets: [
    { label: 'http://example.org/HobbyShape', selector: 'SELECT ?s WHERE { ?s ?p ?o FILTER(REPLACE(STR(?s), "^([^:/?#]+:(//[^/?#]*)?).*$", "$1") = "http://e2.example") }' },
  ]}));
  writeFileSync(join(folder, 'manifest.json'), JSON.stringify({ datasets: [
    { name: 'e1', endpoint: 'urn:dataset:e1', shex: 'e1.shex' },
    { name: 'e2', endpoint: 'urn:dataset:e2', shex: 'e2.shex', targets: 'e2.targets.json' },
  ]}));
  return { folder, path: join(folder, 'manifest.json') };
}

describe('closeSchema', () => {
  it('closes every shape, nested in a conjunction or not, without changing the input', () => {
    const schema = parseShExC(`${PREFIXES} ex:A [<http://a/>~] AND { foaf:name . } ex:B { foaf:knows . }`);
    const closed = closeSchema(schema);
    expect(JSON.stringify(closed).match(/"closed":true/gu)).toHaveLength(2);
    expect(JSON.stringify(schema)).not.toContain('"closed"');
  });
});

describe('shape index files', () => {
  it('writes the closed shapes, the targets and the index, with documents relative to the index', () => {
    const { folder, path } = manifest();
    const out = join(folder, 'index');
    writeShapeIndex(readManifest(path), out, 'urn:sass:shape-index');
    expect(readFileSync(join(out, 'shape-index.ttl'), 'utf8')).toBe(`@prefix si: <https://shapeIndex.com#> .

<urn:sass:shape-index>
  a si:ShapeIndex ;
  si:entry [ a si:Entry ; si:shape <http://example.org/UserShape> ; si:subweb <urn:dataset:e1> ;
    si:schema <shapes/e1.shexj> ] ;
  si:entry [ a si:Entry ; si:shape <http://example.org/HobbyShape> ; si:subweb <urn:dataset:e2> ;
    si:schema <shapes/e2.shexj> ; si:targets <targets/e2.targets.json> ] .
`);
    const users = JSON.parse(readFileSync(join(out, 'shapes', 'e1.shexj'), 'utf8')) as { shapes: unknown[] };
    expect(JSON.stringify(users)).toContain('"closed":true');
    expect(readFileSync(join(out, 'targets', 'e2.targets.json'), 'utf8'))
      .toBe(readFileSync(join(folder, 'e2.targets.json'), 'utf8'));
  });

  it('reads the index into the same LCGs as the manifest, since the reader takes the shapes as closed', () => {
    const { folder, path } = manifest();
    const out = join(folder, 'index');
    writeShapeIndex(readManifest(path), out, 'urn:sass:shape-index');
    const { index, reach } = readShapeIndex(join(out, 'shape-index.ttl'));
    expect(reach).toEqual(new Map());
    expect(buildLcgs(index)).toEqual(buildLcgs(shapeIndex(readManifest(path))));
  });

  it('records the ASK reach in the index, replacing an earlier one, and reads it back', () => {
    const { folder, path } = manifest();
    const out = join(folder, 'index');
    const file = join(out, 'shape-index.ttl');
    writeShapeIndex(readManifest(path), out, 'urn:sass:shape-index');
    writeReachToShapeIndex(file, { created: '2026-11-01T00:00:00.000Z', entries: [], errors: 0 });
    writeReachToShapeIndex(file, {
      created: '2026-11-28T00:00:00.000Z',
      entries: [
        { shape: 'http://example.org/UserShape', predicate: 'http://xmlns.com/foaf/0.1/knows', regions: [ 'urn:r:2', 'urn:r:1' ] },
        { shape: 'http://example.org/HobbyShape', predicate: 'http://xmlns.com/foaf/0.1/name', regions: [] },
      ],
      errors: 2,
    });
    expect(readFileSync(file, 'utf8')).toContain(`  si:reach [ a si:Reach ; si:created "2026-11-28T00:00:00.000Z"^^<http://www.w3.org/2001/XMLSchema#dateTime> ; si:errors 2
    ; si:entry [ si:shape <http://example.org/UserShape> ; si:predicate <http://xmlns.com/foaf/0.1/knows> ; si:region <urn:r:2> ; si:region <urn:r:1> ]
    ; si:entry [ si:shape <http://example.org/HobbyShape> ; si:predicate <http://xmlns.com/foaf/0.1/name> ]
  ] .
`);
    expect(readShapeIndexFile(file).reach).toEqual({
      created: '2026-11-28T00:00:00.000Z',
      entries: [
        { shape: 'http://example.org/UserShape', predicate: 'http://xmlns.com/foaf/0.1/knows', regions: [ 'urn:r:1', 'urn:r:2' ] },
        { shape: 'http://example.org/HobbyShape', predicate: 'http://xmlns.com/foaf/0.1/name', regions: [] },
      ],
      errors: 2,
    });
    expect(readShapeIndex(file).reach).toEqual(new Map([
      [ reachKey('http://example.org/UserShape', 'http://xmlns.com/foaf/0.1/knows'), new Set([ 'urn:r:1', 'urn:r:2' ]) ],
      [ reachKey('http://example.org/HobbyShape', 'http://xmlns.com/foaf/0.1/name'), new Set() ],
    ]));
  });

  it('reads a ShExC document, and a shape stored by two endpoints', () => {
    const folder = mkdtempSync(join(tmpdir(), 'shape-index-'));
    writeFileSync(join(folder, 'users.shex'), USERS);
    writeFileSync(join(folder, 'shape-index.ttl'), `@prefix si: <https://shapeIndex.com#> .
<urn:i> a si:ShapeIndex ;
  si:entry [ si:shape <http://example.org/UserShape> ; si:subweb <urn:e1> ; si:schema <users.shex> ] ;
  si:entry [ si:shape <http://example.org/UserShape> ; si:subweb <urn:e2> ; si:schema <users.shex> ] .
`);
    const { index } = readShapeIndex(join(folder, 'shape-index.ttl'));
    expect(index.map(entry => [ entry.shape.label, entry.endpoints ]))
      .toEqual([[ 'http://example.org/UserShape', [ 'urn:e1', 'urn:e2' ] ]]);
  });

  it.each([
    [ 'no index', '<urn:x> <urn:p> <urn:o> .', 'expected one si:ShapeIndex, found 0' ],
    [ 'an incomplete entry', '<urn:i> a si:ShapeIndex ; si:entry [ si:shape <urn:s> ] .', 'an entry needs si:shape, si:subweb and si:schema' ],
    [ 'an unknown shape', '<urn:i> a si:ShapeIndex ; si:entry [ si:shape <urn:s> ; si:subweb <urn:e> ; si:schema <users.shex> ] .', 'the shape urn:s is not in' ],
  ])('rejects %s', (_, body, message) => {
    const folder = mkdtempSync(join(tmpdir(), 'shape-index-'));
    writeFileSync(join(folder, 'users.shex'), USERS);
    writeFileSync(join(folder, 'shape-index.ttl'), `@prefix si: <https://shapeIndex.com#> .\n${body}\n`);
    expect(() => readShapeIndex(join(folder, 'shape-index.ttl'))).toThrow(message);
  });
});
