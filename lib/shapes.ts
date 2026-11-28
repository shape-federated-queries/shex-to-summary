/**
 * The shapes of the paper (Def. 3, `s = (t, C_E, TC)`) read from a ShExJ schema and the targets of its shapes.
 *
 * - The target `t` is read from the SPARQL selector of the shape in a `targets.json` file: an authority selector
 *   (`REPLACE(STR(?s), ...) = "<scheme>://<authority>"`), a blank-node selector (`isBlank(?s)`), or, without
 *   targets, an unknown target, whose selected IRIs are taken as every IRI.
 * - `C_E` is the IRI stem of a shape `[<stem>~] AND { ... }`.
 * - `TC` is the set of alternatives of the triple expression, in disjunctive normal form: an EachOf is the
 *   product of the alternatives of its members, a OneOf their union.
 * - Each triple constraint `(p, C_O, r)` has its options `C_O`: a reference to a shape, a single allowed value,
 *   or another constraint on the object, kept as its ShExJ node constraint.
 */
import * as ShExParser from '@shexjs/parser';
import type { NodeConstraint, Schema, shapeExpr, shapeExprOrRef, tripleExpr, tripleExprOrRef } from 'shexj';

export const UNBOUNDED = -1;

/** The value of an allowed value, an IRI or a literal, in N-Triples syntax. */
export type Term = string;

export type Option =
  | { readonly kind: 'reference'; readonly shape: string }
  | { readonly kind: 'value'; readonly value: Term }
  | { readonly kind: 'constraint'; readonly constraint: NodeConstraint };

export interface TripleConstraint {
  readonly predicate: string;
  readonly min: number;
  readonly max: number;
  readonly options: readonly Option[];
}

export type Target =
  | { readonly kind: 'authority'; readonly authority: string }
  | { readonly kind: 'blank' }
  | { readonly kind: 'unknown' };

export interface Shape {
  readonly label: string;
  readonly target: Target;
  /** The IRI stems of `C_E`, or undefined when `C_E` does not constrain the IRIs. */
  readonly stems: readonly string[] | undefined;
  /** The alternatives `TC`, each a list of triple constraints. */
  readonly alternatives: readonly (readonly TripleConstraint[])[];
}

export interface TargetDescription {
  readonly label: string;
  readonly selector: string;
}

const AUTHORITY_SELECTOR = /"\$1"\)\s*=\s*"([^"]*)"/u;
const BLANK_SELECTOR = 'isBlank(?s)';

/** Parses a ShExC schema into ShExJ. */
export function parseShExC(shexc: string, base = 'http://example.org/'): Schema {
  return ShExParser.construct(base).parse(shexc);
}

/** The shapes of a schema, with the targets of `targets` (by shape label), or unknown targets without them. */
export function readShapes(schema: Schema, targets?: readonly TargetDescription[]): Shape[] {
  const selectors = new Map((targets ?? []).map(target => [ target.label, target.selector ]));
  return (schema.shapes ?? []).map((declaration) => {
    const { stems, shape } = splitStem(declaration.shapeExpr, declaration.id);
    return {
      label: declaration.id,
      target: readTarget(declaration.id, selectors.get(declaration.id), targets !== undefined),
      stems,
      alternatives: shape.expression === undefined ? [ [] ] : alternatives(shape.expression, declaration.id),
    };
  });
}

function readTarget(label: string, selector: string | undefined, hasTargets: boolean): Target {
  if (selector === undefined) {
    if (hasTargets) {
      throw new Error(`${label}: no target`);
    }
    return { kind: 'unknown' };
  }
  if (selector.includes(BLANK_SELECTOR)) {
    return { kind: 'blank' };
  }
  const match = AUTHORITY_SELECTOR.exec(selector);
  if (match?.[1] === undefined) {
    throw new Error(`${label}: unsupported selector ${selector}`);
  }
  return { kind: 'authority', authority: match[1] };
}

interface ShapeBody {
  readonly expression?: tripleExprOrRef;
}

function splitStem(expression: shapeExpr, label: string): { stems: string[] | undefined; shape: ShapeBody } {
  if (expression.type === 'Shape') {
    rejectShapeKeys(expression, label);
    return { stems: undefined, shape: expression };
  }
  if (expression.type === 'ShapeAnd' && expression.shapeExprs.length === 2) {
    const [ constraint, shape ] = expression.shapeExprs;
    if (
      typeof constraint === 'object' &&
      constraint.type === 'NodeConstraint' &&
      typeof shape === 'object' &&
      shape.type === 'Shape' &&
      constraint.values !== undefined &&
      constraint.values.every(value => typeof value === 'object' && value.type === 'IriStem')
    ) {
      rejectShapeKeys(shape, label);
      return {
        stems: constraint.values.map(value => (value as { stem: string }).stem),
        shape,
      };
    }
  }
  throw new Error(`${label}: unsupported shape expression ${JSON.stringify(expression).slice(0, 200)}`);
}

function rejectShapeKeys(shape: object, label: string): void {
  const unsupported = Object.keys(shape).filter(key => ![ 'type', 'expression', 'closed', 'id' ].includes(key));
  if (unsupported.length > 0) {
    throw new Error(`${label}: unsupported shape keys ${unsupported.join(', ')}`);
  }
}

/**
 * The alternatives of a triple expression. A group with a maximum above one can repeat with different
 * alternatives, so it becomes a single alternative with all its triple constraints, which accepts every
 * combination of its repetitions. A group with a minimum of zero also has the empty alternative.
 */
function alternatives(expression: tripleExprOrRef, label: string): TripleConstraint[][] {
  if (typeof expression === 'string') {
    throw new Error(`${label}: unsupported triple expression reference ${expression}`);
  }
  const found = groupAlternatives(expression, label);
  const min = expression.type === 'TripleConstraint' ? 1 : expression.min ?? 1;
  const max = expression.type === 'TripleConstraint' ? 1 : expression.max ?? 1;
  const repeated = max === UNBOUNDED || max > 1 ? [ found.flat() ] : found;
  return min === 0 ? [ ...repeated, [] ] : repeated;
}

function groupAlternatives(expression: tripleExpr, label: string): TripleConstraint[][] {
  switch (expression.type) {
    case 'TripleConstraint':
      if (expression.inverse) {
        throw new Error(`${label}: unsupported inverse triple constraint ${expression.predicate}`);
      }
      return [ [ {
        predicate: expression.predicate,
        min: expression.min ?? 1,
        max: expression.max ?? 1,
        options: expression.valueExpr === undefined ? [ ANY ] : options(expression.valueExpr, label),
      } ] ];
    case 'EachOf':
      return expression.expressions.reduce<TripleConstraint[][]>(
        (product, member) => product.flatMap(left => alternatives(member, label).map(right => [ ...left, ...right ])),
        [ [] ],
      );
    case 'OneOf':
      return expression.expressions.flatMap(member => alternatives(member, label));
  }
}

/** A triple constraint without value expression accepts any object. */
const ANY: Option = { kind: 'constraint', constraint: { type: 'NodeConstraint' } };

function options(expression: shapeExprOrRef, label: string): Option[] {
  if (typeof expression === 'string') {
    return [ { kind: 'reference', shape: expression } ];
  }
  if (expression.type === 'ShapeOr') {
    return expression.shapeExprs.flatMap(member => options(member, label));
  }
  if (expression.type === 'NodeConstraint') {
    const keys = Object.keys(expression).filter(key => key !== 'type');
    if (keys.length === 1 && keys[0] === 'values' && expression.values!.every(value => isPlainValue(value))) {
      return expression.values!.map(value => ({ kind: 'value', value: valueTerm(value) }));
    }
    return [ { kind: 'constraint', constraint: expression } ];
  }
  // An inline shape is an anonymous reference: its objects are IRIs or blank nodes, which only NONLITERAL
  // over-approximates, keeping every link.
  if (expression.type === 'Shape' || expression.type === 'ShapeAnd') {
    return [ { kind: 'constraint', constraint: { type: 'NodeConstraint', nodeKind: 'nonliteral' } } ];
  }
  throw new Error(`${label}: unsupported value expression ${JSON.stringify(expression).slice(0, 200)}`);
}

type ValueSetValue = NonNullable<NodeConstraint['values']>[number];

function isPlainValue(value: ValueSetValue): boolean {
  return typeof value === 'string' || (typeof value === 'object' && 'value' in value);
}

/** An allowed value in N-Triples syntax. */
export function valueTerm(value: ValueSetValue): Term {
  if (typeof value === 'string') {
    return `<${value}>`;
  }
  if (typeof value === 'object' && 'value' in value) {
    const lexical = `"${escapeLiteral(String(value.value))}"`;
    if ('language' in value && value.language) {
      return `${lexical}@${value.language}`;
    }
    if ('type' in value && value.type && value.type !== 'http://www.w3.org/2001/XMLSchema#string') {
      return `${lexical}^^<${value.type}>`;
    }
    return lexical;
  }
  throw new Error(`not a plain value ${JSON.stringify(value)}`);
}

export function escapeLiteral(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n').replaceAll('\r', '\\r');
}
