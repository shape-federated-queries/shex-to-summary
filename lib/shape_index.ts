/**
 * The shape index `SI = {s_i ↦ IRI_i}` (paper, §"Summaries"), published in Turtle with the shape index vocabulary,
 * as the input of the summaries of SASS:
 *
 * - every entry names a shape, the endpoint storing its entities, the document of its schema and the targets of its
 *   shapes, relative to the index;
 * - the documents are the shapes **closed** (every ShExJ `Shape` has `closed: true`), in ShExJ: the shapes are
 *   verified as closed, and closing them is an explicit step instead of an assumption of the reader;
 * - the ASK reach of the regions (`si:Reach`), once computed, is recorded in the index with the time of its queries.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Parser } from 'n3';
import type { Schema } from 'shexj';
import type { ReachFile } from './ask_reach';
import type { Manifest } from './index_file';
import { SI } from './index_file';
import type { IndexEntry, Reach } from './lcg';
import { reachKey } from './lcg';
import { parseShExC, readShapes, type TargetDescription } from './shapes';

const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const XSD_DATE_TIME = 'http://www.w3.org/2001/XMLSchema#dateTime';

/** An entry of a shape index: a shape, its endpoint, and where its schema and targets are. */
export interface ShapeIndexEntry {
  readonly shape: string;
  readonly endpoint: string;
  /** The path of the schema document (ShExJ, or ShExC for another extension). */
  readonly schema: string;
  /** The path of the `targets.json` of the schema, if any. */
  readonly targets?: string;
}

/** A shape index read from its Turtle file, with absolute paths. */
export interface ShapeIndexFile {
  readonly iri: string;
  readonly entries: readonly ShapeIndexEntry[];
  readonly reach?: ReachFile;
}

/** The schema with every shape closed, without changing the input. */
export function closeSchema(schema: Schema): Schema {
  const close = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map(close);
    }
    if (value !== null && typeof value === 'object') {
      const copy = Object.fromEntries(Object.entries(value).map(([ key, member ]) => [ key, close(member) ]));
      return copy.type === 'Shape' ? { ...copy, closed: true } : copy;
    }
    return value;
  };
  return <Schema> close(schema);
}

/**
 * Writes the shape index of a manifest into `folder`: `shapes/<dataset>.shexj` (the closed shapes),
 * `targets/<dataset>.targets.json`, and `shape-index.ttl`.
 */
export function writeShapeIndex(manifest: Manifest, folder: string, iri: string): ShapeIndexFile {
  mkdirSync(join(folder, 'shapes'), { recursive: true });
  const entries: ShapeIndexEntry[] = [];
  for (const dataset of manifest.datasets) {
    const schema = closeSchema(parseShExC(readFileSync(dataset.shex, 'utf8')));
    const schemaPath = join(folder, 'shapes', `${dataset.name}.shexj`);
    writeFileSync(schemaPath, `${JSON.stringify(schema, null, 2)}\n`);
    let targetsPath: string | undefined;
    if (dataset.targets !== undefined) {
      mkdirSync(join(folder, 'targets'), { recursive: true });
      targetsPath = join(folder, 'targets', `${dataset.name}.targets.json`);
      copyFileSync(dataset.targets, targetsPath);
    }
    for (const shape of readShapes(schema)) {
      entries.push({
        shape: shape.label,
        endpoint: dataset.endpoint,
        schema: schemaPath,
        ...targetsPath === undefined ? {} : { targets: targetsPath },
      });
    }
  }
  const index = { iri, entries };
  writeFileSync(join(folder, 'shape-index.ttl'), shapeIndexTurtle(index, join(folder, 'shape-index.ttl')));
  return index;
}

/** The shape index in Turtle; the documents are written relative to `path`, where the index is written. */
export function shapeIndexTurtle(index: ShapeIndexFile, path: string): string {
  const folder = dirname(path);
  const document = (file: string): string => `<${relative(folder, file).split('\\').join('/')}>`;
  const entries = index.entries.map(entry => [
    `  si:entry [ a si:Entry ; si:shape <${entry.shape}> ; si:subweb <${entry.endpoint}> ;`,
    `    si:schema ${document(entry.schema)}${entry.targets === undefined ? '' : ` ; si:targets ${document(entry.targets)}`} ]`,
  ].join('\n'));
  const reach = index.reach === undefined ? [] : [ [
    `  si:reach [ a si:Reach ; si:created "${index.reach.created}"^^<${XSD_DATE_TIME}>${
      index.reach.errors === undefined ? '' : ` ; si:errors ${index.reach.errors}`}`,
    ...index.reach.entries.map(entry => `    ; si:entry [ si:shape <${entry.shape}> ; si:predicate <${entry.predicate}>${
      entry.regions.map(region => ` ; si:region <${region}>`).join('')} ]`),
    '  ]',
  ].join('\n') ];
  return `@prefix si: <${SI}> .\n\n<${index.iri}>\n  a si:ShapeIndex ;\n${[ ...entries, ...reach ].join(' ;\n')} .\n`;
}

/** Reads a shape index from its Turtle file; relative documents are resolved against the file. */
export function readShapeIndexFile(path: string): ShapeIndexFile {
  const quads = new Parser({ baseIRI: pathToFileURL(path).href }).parse(readFileSync(path, 'utf8'));
  const objects = (subject: string, predicate: string): string[] => quads
    .filter(quad => quad.subject.value === subject && quad.predicate.value === `${SI}${predicate}`)
    .map(quad => quad.object.value);
  const one = (subject: string, predicate: string): string | undefined => objects(subject, predicate)[0];
  const indexes = quads.filter(quad => quad.predicate.value === RDF_TYPE && quad.object.value === `${SI}ShapeIndex`);
  if (indexes.length !== 1) {
    throw new Error(`${path}: expected one si:ShapeIndex, found ${indexes.length}`);
  }
  const iri = indexes[0]!.subject.value;
  const entries = objects(iri, 'entry').map((node) => {
    const [ shape, endpoint, schema ] = [ 'shape', 'subweb', 'schema' ].map(predicate => one(node, predicate));
    if (shape === undefined || endpoint === undefined || schema === undefined) {
      throw new Error(`${path}: an entry needs si:shape, si:subweb and si:schema`);
    }
    const targets = one(node, 'targets');
    return {
      shape,
      endpoint,
      schema: fileURLToPath(schema),
      ...targets === undefined ? {} : { targets: fileURLToPath(targets) },
    };
  });
  const reachNode = one(iri, 'reach');
  const errors = reachNode === undefined ? undefined : one(reachNode, 'errors');
  const reach = reachNode === undefined ? undefined : {
    created: one(reachNode, 'created')!,
    ...errors === undefined ? {} : { errors: Number(errors) },
    entries: objects(reachNode, 'entry').map(node => ({
      shape: one(node, 'shape')!,
      predicate: one(node, 'predicate')!,
      regions: objects(node, 'region').sort(),
    })),
  };
  return { iri, entries, ...reach === undefined ? {} : { reach }};
}

/** The shape index `SI` of a shape index file, with the shapes of its documents, and its reach. */
export function readShapeIndex(path: string): { index: IndexEntry[]; reach: Reach } {
  const file = readShapeIndexFile(path);
  const documents = new Map<string, Map<string, IndexEntry['shape']>>();
  const index: IndexEntry[] = [];
  for (const entry of file.entries) {
    let shapes = documents.get(entry.schema);
    if (shapes === undefined) {
      const text = readFileSync(entry.schema, 'utf8');
      const schema = entry.schema.endsWith('.shexj') || entry.schema.endsWith('.json') ?
        <Schema> JSON.parse(text) :
        parseShExC(text);
      const targets = entry.targets === undefined ?
        undefined :
        (<{ targets: TargetDescription[] }> JSON.parse(readFileSync(entry.targets, 'utf8'))).targets;
      shapes = new Map(readShapes(schema, targets).map(shape => [ shape.label, shape ]));
      documents.set(entry.schema, shapes);
    }
    const shape = shapes.get(entry.shape);
    if (shape === undefined) {
      throw new Error(`${path}: the shape ${entry.shape} is not in ${entry.schema}`);
    }
    const existing = index.find(found => found.shape.label === entry.shape);
    if (existing === undefined) {
      index.push({ shape, endpoints: [ entry.endpoint ] });
    } else {
      (<string[]> existing.endpoints).push(entry.endpoint);
    }
  }
  const reach = new Map((file.reach?.entries ?? []).map(entry =>
    [ reachKey(entry.shape, entry.predicate), new Set(entry.regions) ]));
  return { index, reach };
}

/** Records the ASK reach in a shape index file, replacing an earlier one. */
export function writeReachToShapeIndex(path: string, reach: ReachFile): void {
  const file = readShapeIndexFile(path);
  writeFileSync(path, shapeIndexTurtle({ ...file, reach }, path));
}
