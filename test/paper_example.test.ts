/**
 * The running example of the paper (Fig. "Shapes of the running example and their coarse and refined LCGs"):
 * ex:UserShape stored by e1, ex:HobbyShape and ex:ClubShape stored by e2.
 */
import { describe, expect, it } from 'vitest';
import { buildLcgs, type IndexEntry, type Lcgs, reachKey, toNQuads } from '../lib/lcg';
import { parseShExC, readShapes } from '../lib/shapes';

const EX = 'http://example.org/';
const FOAF = 'http://xmlns.com/foaf/0.1/';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';

const SCHEMA = `
PREFIX ex: <${EX}>
PREFIX foaf: <${FOAF}>
PREFIX xsd: <${XSD}>
PREFIX user: <http://e1.example/user/>
PREFIX hob: <http://e2.example/hobby/>
PREFIX club: <http://e2.example/club/>
ex:UserShape [user:~] AND CLOSED {
  a [ex:User] ;
  ( foaf:name LITERAL
  | foaf:givenName xsd:string ;
    foaf:familyName xsd:string ) ;
  foaf:age xsd:integer
    MAXINCLUSIVE 150 ? ;
  ex:hobby @ex:HobbyShape * ;
  foaf:knows IRI *
}
ex:HobbyShape [hob:~] AND CLOSED {
  a [ex:Hobby] ;
  foaf:name xsd:string ;
  ex:category ["sport" "game"]
}
ex:ClubShape [club:~] AND CLOSED {
  a [ex:Club] ;
  ex:practices @ex:HobbyShape ;
  ex:member @ex:UserShape *
}`;

function index(): IndexEntry[] {
  const shapes = readShapes(parseShExC(SCHEMA));
  const endpoint = (label: string): string => label === `${EX}UserShape` ? 'http://e1/sparql' : 'http://e2/sparql';
  return shapes.map(shape => ({ shape, endpoints: [ endpoint(shape.label) ] }));
}

/** Names the fresh IRIs of the LCGs as in the figure, to compare their triples exactly. */
function named(lcgs: Lcgs): (triple: string) => string {
  const names = new Map<string, string>();
  for (const region of lcgs.regions) {
    names.set(region.iri, `ex:${region.shapes[0]!.slice(EX.length).replace('Shape', 'Region')}`);
  }
  for (const [ identifier, options ] of Object.entries(lcgs.identifiers)) {
    names.set(identifier, `ex:id(${JSON.stringify(options)})`);
  }
  return triple => triple.replaceAll(/<([^>]+)>/gu, (whole, iri: string) => names.get(iri) ?? whole);
}

function triplesOf(lcgs: Lcgs, shape: string, alternative: number | null): string[] {
  const name = named(lcgs);
  const found = lcgs.lcgs.filter(lcg => lcg.shape === `${EX}${shape}` && lcg.alternative === alternative);
  expect(found).toHaveLength(1);
  return found[0]!.triples.map(name);
}

const L1 = `ex:id(${JSON.stringify([ { kind: 'constraint', constraint: { type: 'NodeConstraint', nodeKind: 'literal' } } ])})`;
const L2 = `ex:id(${JSON.stringify([ { kind: 'constraint', constraint: { type: 'NodeConstraint', datatype: `${XSD}string` } } ])})`;
const L3 = `ex:id(${JSON.stringify([ { kind: 'constraint', constraint: { type: 'NodeConstraint', datatype: `${XSD}integer`, maxinclusive: 150 } } ])})`;
const L4 = `ex:id(${JSON.stringify([ { kind: 'constraint', constraint: { type: 'NodeConstraint', nodeKind: 'iri' } } ])})`;

describe('the running example', () => {
  it('has one region per shape, since the stems are disjoint', () => {
    const lcgs = buildLcgs(index());
    expect(lcgs.regions.map(region => region.shapes)).toEqual(expect.arrayContaining([
      [ `${EX}ClubShape` ],
      [ `${EX}HobbyShape` ],
      [ `${EX}UserShape` ],
    ]));
    expect(lcgs.regions).toHaveLength(3);
    expect(lcgs.blankShapes).toEqual([]);
  });

  it('builds the coarse LCG of ex:UserShape, whose foaf:knows reaches every region before the ASK queries', () => {
    expect(triplesOf(buildLcgs(index()), 'UserShape', null).sort()).toEqual([
      `ex:UserRegion <${FOAF}age> ${L3}`,
      `ex:UserRegion <${FOAF}familyName> ${L2}`,
      `ex:UserRegion <${FOAF}givenName> ${L2}`,
      `ex:UserRegion <${FOAF}knows> ex:ClubRegion`,
      `ex:UserRegion <${FOAF}knows> ex:HobbyRegion`,
      `ex:UserRegion <${FOAF}knows> ex:UserRegion`,
      `ex:UserRegion <${FOAF}knows> ${L4}`,
      `ex:UserRegion <${FOAF}name> ${L1}`,
      `ex:UserRegion <${EX}hobby> ex:HobbyRegion`,
      `ex:UserRegion <${RDF_TYPE}> <${EX}User>`,
    ].sort());
  });

  it('builds the LCGs of the figure once the ASK queries keep only the users for foaf:knows', () => {
    const plain = buildLcgs(index());
    const user = plain.regions.find(region => region.shapes[0] === `${EX}UserShape`)!.iri;
    const lcgs = buildLcgs(index(), new Map([ [ reachKey(`${EX}UserShape`, `${FOAF}knows`), new Set([ user ]) ] ]));
    const common = [
      `ex:UserRegion <${FOAF}age> ${L3}`,
      `ex:UserRegion <${FOAF}knows> ex:UserRegion`,
      `ex:UserRegion <${FOAF}knows> ${L4}`,
      `ex:UserRegion <${EX}hobby> ex:HobbyRegion`,
      `ex:UserRegion <${RDF_TYPE}> <${EX}User>`,
    ];
    expect(triplesOf(lcgs, 'UserShape', null).sort()).toEqual([
      ...common,
      `ex:UserRegion <${FOAF}familyName> ${L2}`,
      `ex:UserRegion <${FOAF}givenName> ${L2}`,
      `ex:UserRegion <${FOAF}name> ${L1}`,
    ].sort());
    expect(triplesOf(lcgs, 'UserShape', 0).sort()).toEqual([ ...common, `ex:UserRegion <${FOAF}name> ${L1}` ].sort());
    expect(triplesOf(lcgs, 'UserShape', 1).sort()).toEqual([
      ...common,
      `ex:UserRegion <${FOAF}familyName> ${L2}`,
      `ex:UserRegion <${FOAF}givenName> ${L2}`,
    ].sort());
    expect(triplesOf(lcgs, 'HobbyShape', null).sort()).toEqual([
      `ex:HobbyRegion <${EX}category> "game"`,
      `ex:HobbyRegion <${EX}category> "sport"`,
      `ex:HobbyRegion <${FOAF}name> ${L2}`,
      `ex:HobbyRegion <${RDF_TYPE}> <${EX}Hobby>`,
    ].sort());
    expect(triplesOf(lcgs, 'ClubShape', null).sort()).toEqual([
      `ex:ClubRegion <${EX}member> ex:UserRegion`,
      `ex:ClubRegion <${EX}practices> ex:HobbyRegion`,
      `ex:ClubRegion <${RDF_TYPE}> <${EX}Club>`,
    ].sort());
  });

  it('shares the identifier of xsd:string between users and hobbies, and maps each LCG to its endpoint', () => {
    const lcgs = buildLcgs(index());
    expect(Object.keys(lcgs.identifiers)).toHaveLength(4);
    const endpoints = Object.fromEntries(lcgs.lcgs.map(lcg => [ `${lcg.shape} ${lcg.alternative}`, lcg.endpoints ]));
    expect(endpoints).toEqual({
      [`${EX}UserShape null`]: [ 'http://e1/sparql' ],
      [`${EX}UserShape 0`]: [ 'http://e1/sparql' ],
      [`${EX}UserShape 1`]: [ 'http://e1/sparql' ],
      [`${EX}HobbyShape null`]: [ 'http://e2/sparql' ],
      [`${EX}HobbyShape 0`]: [ 'http://e2/sparql' ],
      [`${EX}ClubShape null`]: [ 'http://e2/sparql' ],
      [`${EX}ClubShape 0`]: [ 'http://e2/sparql' ],
    });
  });

  it('serializes one named graph per LCG of a level', () => {
    const lcgs = buildLcgs(index());
    const coarse = toNQuads(lcgs, 'coarse').trimEnd().split('\n');
    expect(coarse).toHaveLength(10 + 4 + 3);
    const graphs = new Set(coarse.map(quad => /<([^>]+)> \.$/u.exec(quad)![1]));
    expect(graphs).toEqual(new Set(lcgs.lcgs.filter(lcg => lcg.level === 'coarse').map(lcg => lcg.iri)));
  });
});
