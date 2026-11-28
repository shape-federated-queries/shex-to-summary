/**
 * The summary of the original FedUP (Aimonier-Davat et al., WWW 2024), `ψ_h` with modulo 0 or 1, as implemented
 * by `fr.gdd.fedup.summary.ModuloOnSuffix` of https://github.com/GDD-Nantes/fedup:
 *
 * - an IRI becomes `<scheme>://<host>`, with `java.net.URI` semantics: the host excludes the user information and
 *   the port, and is `null` when the authority is not a server-based one (a registry-based authority such as
 *   `bio2rdf_dataset%3A...`, or no authority as in `urn:x`); an IRI that `java.net.URI` rejects becomes
 *   `https://donotcare.com/whatever`;
 * - a literal becomes the string `"any"`;
 * - a blank node becomes the single blank node `_:any`;
 * - predicates are left untouched.
 *
 * Each endpoint is summarized in its own named graph, named by the endpoint IRI, and duplicate quads are removed.
 */
import type { Readable } from 'node:stream';
import type * as RDF from '@rdfjs/types';
import { Parser, StreamParser } from 'n3';

export const DO_NOT_CARE = 'https://donotcare.com/whatever';

/**
 * Characters `java.net.URI` accepts in an IRI: unreserved, reserved, `%` escapes, and non-ASCII characters
 * other than controls and spaces (its "other" category).
 */
const URI_CHARACTERS = /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%\u0080-\u{10FFFF}]*$/u;
const SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):(.*)$/su;
const HOSTNAME = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)*[A-Za-z](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.?$/u;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/u;
const IPV6 = /^\[[0-9A-Fa-f:.]+\]$/u;
const PORT = /^\d*$/u;

/** The summarized form of an IRI: `<scheme>://<host>`. */
export function summarizeIri(iri: string): string {
  if (!URI_CHARACTERS.test(iri) || /%(?![0-9A-Fa-f]{2})/u.test(iri) || iri.split('#').length > 2 ||
    misplacedBrackets(iri)) {
    return DO_NOT_CARE;
  }
  const scheme = SCHEME.exec(iri);
  if (scheme === null) {
    return DO_NOT_CARE;
  }
  return `${scheme[1]}://${host(scheme[2]!)}`;
}

/** `java.net.URI` only accepts brackets around an IPv6 address in the authority. */
function misplacedBrackets(iri: string): boolean {
  const authority = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/?#]*)/u.exec(iri)?.[1] ?? '';
  const outside = iri.replace(authority, '');
  return /[[\]]/u.test(outside) || (/[[\]]/u.test(authority) && !/^(?:[^@]*@)?\[[^\]]*\](?::\d*)?$/u.test(authority));
}

function isIpv4(host: string): boolean {
  return IPV4.test(host) && host.split('.').every(octet => Number(octet) <= 255);
}

/** `java.net.URI#getHost` of the scheme-specific part (with fragment), as a string (`null` when absent). */
function host(rest: string): string {
  if (!rest.startsWith('//')) {
    return 'null';
  }
  const end = rest.slice(2).search(/[/?#]/u);
  const authority = end === -1 ? rest.slice(2) : rest.slice(2, 2 + end);
  const withoutUser = authority.includes('@') ? authority.slice(authority.lastIndexOf('@') + 1) : authority;
  let hostPart = withoutUser;
  let port = '';
  if (withoutUser.startsWith('[')) {
    const close = withoutUser.indexOf(']');
    hostPart = withoutUser.slice(0, close + 1);
    port = withoutUser.slice(close + 1).replace(/^:/u, '');
  } else if (withoutUser.includes(':')) {
    hostPart = withoutUser.slice(0, withoutUser.lastIndexOf(':'));
    port = withoutUser.slice(withoutUser.lastIndexOf(':') + 1);
  }
  const serverBased = (HOSTNAME.test(hostPart) || isIpv4(hostPart) || IPV6.test(hostPart)) && PORT.test(port);
  return serverBased ? hostPart : 'null';
}

/** The summarized form of a term, in N-Triples syntax. */
export function summarizeTerm(term: RDF.Term): string {
  switch (term.termType) {
    case 'NamedNode':
      return `<${summarizeIri(term.value)}>`;
    case 'Literal':
      return '"any"';
    case 'BlankNode':
      return '_:any';
    default:
      throw new Error(`cannot summarize a ${term.termType}`);
  }
}

/** The summary quads of one endpoint's N-Triples (or Turtle), in N-Quads syntax, without duplicates. */
export function summarize(data: string, endpoint: string): Set<string> {
  const quads = new Set<string>();
  for (const quad of new Parser().parse(data)) {
    quads.add(summaryQuad(quad, endpoint));
  }
  return quads;
}

/**
 * The summary quads of one endpoint's N-Triples (or Turtle) read from a stream, added to `quads`. The data is
 * never held in memory, only the summary, so it scales to datasets larger than the memory.
 */
export async function summarizeStream(input: Readable, endpoint: string, quads = new Set<string>()):
Promise<Set<string>> {
  const parser = new StreamParser();
  input.on('error', (error: Error) => parser.destroy(error));
  input.pipe(parser);
  for await (const quad of parser as AsyncIterable<RDF.Quad>) {
    quads.add(summaryQuad(quad, endpoint));
  }
  return quads;
}

function summaryQuad(quad: RDF.Quad, endpoint: string): string {
  return `${summarizeTerm(quad.subject)} <${quad.predicate.value}> ${summarizeTerm(quad.object)} <${endpoint}> .`;
}
