import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { DO_NOT_CARE, summarize, summarizeIri, summarizeStream } from '../lib/fedup';

describe('summarizeIri', () => {
  // Expected values computed with `new java.net.URI(iri)`: `getScheme() + "://" + getHost()`, or DO_NOT_CARE when
  // the constructor throws, as FedUP's ModuloOnSuffix(0) does. The port also agrees with Java on the 19,470
  // distinct IRIs of the mini benchmark.
  it.each([
    [ 'http://dbpedia.org/resource/Italy', 'http://dbpedia.org' ],
    [ 'urn:isbn:0451450523', 'urn://null' ],
    [ 'http://user:pw@Host.Example.org:8080/p?q#f', 'http://Host.Example.org' ],
    [ 'http://bio2rdf_dataset%3Abio2rdf-affymetrix-20121004/x', 'http://null' ],
    [ 'http://[::1]:80/x', 'http://[::1]' ],
    [ 'http://256.1.1.1/x', 'http://null' ],
    [ 'http://1.2.3.4/x', 'http://1.2.3.4' ],
    [ 'http://a.b.c./x', 'http://a.b.c.' ],
    [ 'http://-bad.org/x', 'http://null' ],
    [ 'http://x.org/a b', DO_NOT_CARE ],
    [ 'http://x.org/{x}', DO_NOT_CARE ],
    [ 'http://x.org/a[1]', DO_NOT_CARE ],
    [ 'http://x.org/a#b#c', DO_NOT_CARE ],
    [ 'http://x.org/%zz', DO_NOT_CARE ],
    [ 'http://x.org/é', 'http://x.org' ],
    [ 'mailto:a@b.org', 'mailto://null' ],
    [ 'file:///home/x', 'file://null' ],
    [ 'http://x.org:/p', 'http://x.org' ],
    [ 'http://x.org:abc/p', 'http://null' ],
    [ 'http://x_y.org/p', 'http://null' ],
    [ 'http://9x.org/p', 'http://9x.org' ],
    [ 'http://x.9org/p', 'http://null' ],
    [ 'http://x.org.9/p', 'http://null' ],
  ])('summarizes %s as %s', (iri, expected) => {
    expect(summarizeIri(iri)).toBe(expected);
  });
});

describe('summarize', () => {
  it('summarizes subjects and objects, keeps predicates, and removes duplicates', () => {
    const data = [
      '<http://a.org/x> <http://p.org/name> "Alice"@en .',
      '<http://a.org/y> <http://p.org/name> "Bob" .',
      '<http://a.org/x> <http://p.org/knows> <http://b.org/z> .',
      '_:b1 <http://p.org/knows> <http://a.org/x> .',
      '<http://a.org/x> <http://p.org/age> "3"^^<http://www.w3.org/2001/XMLSchema#int> .',
    ].join('\n');
    expect([ ...summarize(data, 'http://e1/sparql') ].sort()).toEqual([
      '<http://a.org> <http://p.org/age> "any" <http://e1/sparql> .',
      '<http://a.org> <http://p.org/knows> <http://b.org> <http://e1/sparql> .',
      '<http://a.org> <http://p.org/name> "any" <http://e1/sparql> .',
      '_:any <http://p.org/knows> <http://a.org> <http://e1/sparql> .',
    ]);
  });

  it('gives the same summary from a stream, in chunks that split terms, and adds to an existing set', async() => {
    const data = [
      '@prefix p: <http://p.org/> .',
      '<http://a.org/x> p:name "Alice"@en ; p:knows <http://b.org/z> .',
      '_:b1 p:knows <http://a.org/x> .',
    ].join('\n');
    const chunks = data.match(/[\s\S]{1,7}/gu)!;
    const existing = new Set([ '<http://c.org> <http://p.org/q> "any" <http://e0/sparql> .' ]);
    const quads = await summarizeStream(Readable.from(chunks), 'http://e1/sparql', existing);
    expect(quads).toBe(existing);
    expect([ ...quads ].sort()).toEqual([
      '<http://a.org> <http://p.org/knows> <http://b.org> <http://e1/sparql> .',
      '<http://a.org> <http://p.org/name> "any" <http://e1/sparql> .',
      '<http://c.org> <http://p.org/q> "any" <http://e0/sparql> .',
      '_:any <http://p.org/knows> <http://a.org> <http://e1/sparql> .',
    ]);
    expect([ ...quads ].filter(quad => quad.endsWith('<http://e1/sparql> .')).sort())
      .toEqual([ ...summarize(data, 'http://e1/sparql') ].sort());
  });

  it('rejects on a syntax error of the stream', async() => {
    await expect(summarizeStream(Readable.from([ '<http://a.org/x> <http://p.org/q> .' ]), 'http://e1/sparql'))
      .rejects.toThrow('Expected entity but got .');
  });
});
